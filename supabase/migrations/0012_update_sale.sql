-- =====================================================================
-- Migration 0012 : modification d'une vente (articles, quantités, remise)
--
-- Prérequis : 0001 -> 0011
--
-- Ajoute uniquement la RPC update_sale. Aucune table existante n'est
-- modifiée, aucun paiement n'est créé ni annulé, les ventes déjà
-- enregistrées ne sont pas réécrites tant qu'on ne les édite pas.
--
-- Comportement :
--   * remplace les lignes de vente (prix/libellés figés sur la nouvelle
--     saisie), recalcule brut / remise / net ;
--   * ajuste le stock par écart (entrée ou sortie) avec mouvements
--     tracés « modification de vente » ;
--   * refuse si le nouveau net est inférieur au total déjà encaissé ;
--   * refuse si la vente est annulée ou si la journée (ancienne ou
--     nouvelle date) est clôturée (garde 0010) ;
--   * ne touche jamais aux paiements.
-- =====================================================================

create or replace function public.update_sale(
  p_sale_id         uuid,
  p_client_id       uuid,
  p_sale_date       date,
  p_items           jsonb,
  p_comment         text default null,
  p_discount_amount numeric default 0
)
returns public.sales
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid         uuid := public.current_workspace_id();
  v_client      public.clients%rowtype;
  v_sale        public.sales%rowtype;
  v_product     public.products%rowtype;
  v_item        jsonb;
  v_raw_pid     text;
  v_pid         uuid;
  v_qty         numeric;
  v_price       numeric;
  v_idx         int;
  v_line_count  int := 0;
  v_found       int := 0;
  v_product_ids uuid[] := array[]::uuid[];
  v_quantities  numeric[] := array[]::numeric[];
  v_prices      numeric[] := array[]::numeric[];
  v_old_ids     uuid[] := array[]::uuid[];
  v_old_qtys    numeric[] := array[]::numeric[];
  v_old_idx     int;
  v_new_idx     int;
  v_all_ids     uuid[] := array[]::uuid[];
  v_available   numeric;
  v_delta       numeric;
  v_subtotal    numeric := 0;
  v_discount    numeric;
  v_total       numeric;
  v_paid        numeric;
  v_sale_date   date;
  v_old_qty     numeric;
  v_new_qty     numeric;
  i             int;
begin
  if v_uid is null then
    raise exception 'Authentification requise.' using errcode = '42501';
  end if;

  if p_sale_id is null then
    raise exception 'Vente introuvable.';
  end if;

  if p_client_id is null then
    raise exception 'Le client est obligatoire.';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'La vente doit contenir au moins un produit.';
  end if;

  -- Verrouille la vente (sérialise deux modifications simultanées).
  select * into v_sale
  from public.sales
  where id = p_sale_id and user_id = v_uid
  for update;

  if not found then
    raise exception 'Vente introuvable.';
  end if;

  if v_sale.status = 'cancelled' then
    raise exception 'Impossible de modifier une vente annulée.';
  end if;

  select * into v_client
  from public.clients
  where id = p_client_id and user_id = v_uid;

  if not found then
    raise exception 'Client introuvable.';
  end if;

  if not v_client.is_active and p_client_id is distinct from v_sale.client_id then
    raise exception 'Le client « % » est archivé et ne peut pas être utilisé.', v_client.name;
  end if;

  -- Anciennes quantités par produit (pour libérer le stock réservé).
  for v_pid, v_qty in
    select si.product_id, sum(si.quantity)
    from public.sale_items si
    where si.sale_id = v_sale.id
    group by si.product_id
    order by si.product_id
  loop
    v_old_ids  := array_append(v_old_ids, v_pid);
    v_old_qtys := array_append(v_old_qtys, v_qty);
  end loop;

  -- Nouvelles lignes : validation + fusion des doublons de produit.
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_raw_pid := nullif(trim(coalesce(v_item ->> 'product_id', '')), '');

    if v_raw_pid is null
       or v_raw_pid !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Chaque ligne de vente doit référencer un produit valide.';
    end if;
    v_pid := v_raw_pid::uuid;

    begin
      v_qty := round((v_item ->> 'quantity')::numeric, 3);
    exception
      when invalid_text_representation or numeric_value_out_of_range then
        raise exception 'Quantité invalide pour un produit de la vente.';
    end;

    if v_qty is null or v_qty <= 0 then
      raise exception 'La quantité doit être strictement supérieure à zéro.';
    end if;

    if v_item ->> 'unit_price' is null or trim(v_item ->> 'unit_price') = '' then
      v_price := null;
    else
      begin
        v_price := round((v_item ->> 'unit_price')::numeric, 2);
      exception
        when invalid_text_representation or numeric_value_out_of_range then
          raise exception 'Prix de vente invalide pour un produit de la vente.';
      end;

      if v_price is null or v_price < 0 then
        raise exception 'Le prix de vente doit être supérieur ou égal à zéro.';
      end if;
    end if;

    v_idx := array_position(v_product_ids, v_pid);
    if v_idx is null then
      v_product_ids := array_append(v_product_ids, v_pid);
      v_quantities  := array_append(v_quantities, v_qty);
      v_prices      := array_append(v_prices, v_price);
      v_line_count  := v_line_count + 1;
    else
      if v_prices[v_idx] is distinct from v_price then
        raise exception 'Le même produit ne peut pas apparaître deux fois avec des prix différents.';
      end if;
      v_quantities[v_idx] := v_quantities[v_idx] + v_qty;
    end if;
  end loop;

  if v_line_count = 0 then
    raise exception 'La vente doit contenir au moins un produit.';
  end if;

  -- Ensemble ordonné des produits à verrouiller (anciens + nouveaux).
  v_all_ids := v_product_ids;
  for i in 1 .. coalesce(array_length(v_old_ids, 1), 0) loop
    if array_position(v_all_ids, v_old_ids[i]) is null then
      v_all_ids := array_append(v_all_ids, v_old_ids[i]);
    end if;
  end loop;

  -- Verrouille les produits dans un ordre constant (anti-deadlock).
  for v_product in
    select * from public.products
    where id = any (v_all_ids) and user_id = v_uid
    order by id
    for update
  loop
    v_found := v_found + 1;
    v_old_idx := array_position(v_old_ids, v_product.id);
    v_new_idx := array_position(v_product_ids, v_product.id);
    v_old_qty := coalesce(v_old_qtys[v_old_idx], 0);
    v_new_qty := coalesce(v_quantities[v_new_idx], 0);

    -- Stock affiché + quantité déjà sortie sur cette vente = disponible réel.
    v_available := v_product.quantity + v_old_qty;

    if v_new_idx is not null then
      if not v_product.is_active and v_old_idx is null then
        raise exception 'Le produit « % » est archivé et ne peut pas être ajouté à la vente.', v_product.name;
      end if;

      if v_prices[v_new_idx] is null then
        v_prices[v_new_idx] := v_product.sale_price;
      end if;

      if v_available < v_new_qty then
        raise exception 'Stock insuffisant pour « % » : disponible %, demandé %.',
          v_product.name, v_available, v_new_qty;
      end if;

      v_subtotal := v_subtotal + round(v_quantities[v_new_idx] * v_prices[v_new_idx], 2);
    end if;
  end loop;

  -- Produits nouveaux introuvables, ou anciens produits déjà absents : OK
  -- pour les anciens (stock déjà « perdu » côté produit), refus pour les nouveaux.
  if v_found < coalesce(array_length(v_all_ids, 1), 0) then
    for i in 1 .. v_line_count loop
      if not exists (
        select 1 from public.products p
        where p.id = v_product_ids[i] and p.user_id = v_uid
      ) then
        raise exception 'Un ou plusieurs produits de la vente sont introuvables.';
      end if;
    end loop;
  end if;

  begin
    v_discount := round(coalesce(p_discount_amount, 0), 2);
  exception
    when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Montant de remise invalide.';
  end;

  if v_discount is null or v_discount < 0 then
    raise exception 'La remise ne peut pas être négative.';
  end if;
  if v_discount > v_subtotal then
    raise exception 'La remise ne peut pas dépasser le montant brut de la vente.';
  end if;

  v_total     := v_subtotal - v_discount;
  v_sale_date := coalesce(p_sale_date, v_sale.sale_date);

  select coalesce(sum(amount), 0) into v_paid
  from public.payments
  where sale_id = v_sale.id and status = 'validated';

  if v_total < coalesce(v_paid, 0) then
    raise exception
      'Le nouveau montant net (% Ar) est inférieur au total déjà encaissé (% Ar). Annulez d''abord un paiement ou augmentez la vente.',
      v_total, coalesce(v_paid, 0);
  end if;

  -- Ajustement de stock : écart = nouvelle qty − ancienne qty.
  perform set_config('app.allow_quantity_change', 'true', true);

  for v_product in
    select * from public.products
    where id = any (v_all_ids) and user_id = v_uid
    order by id
    for update
  loop
    v_old_idx := array_position(v_old_ids, v_product.id);
    v_new_idx := array_position(v_product_ids, v_product.id);
    v_old_qty := coalesce(v_old_qtys[v_old_idx], 0);
    v_new_qty := coalesce(v_quantities[v_new_idx], 0);
    v_delta   := v_new_qty - v_old_qty;

    if v_delta = 0 then
      continue;
    end if;

    if v_delta > 0 then
      insert into public.stock_movements (
        user_id, product_id, type, quantity,
        quantity_before, quantity_after,
        reason, comment, product_reference, product_name, created_by
      ) values (
        v_uid, v_product.id, 'exit', v_delta,
        v_product.quantity, v_product.quantity - v_delta,
        'modification de vente',
        'Modification ' || v_sale.reference,
        v_product.reference, v_product.name, v_uid
      );

      update public.products
      set quantity = quantity - v_delta
      where id = v_product.id;
    else
      insert into public.stock_movements (
        user_id, product_id, type, quantity,
        quantity_before, quantity_after,
        reason, comment, product_reference, product_name, created_by
      ) values (
        v_uid, v_product.id, 'entry', abs(v_delta),
        v_product.quantity, v_product.quantity + abs(v_delta),
        'modification de vente',
        'Modification ' || v_sale.reference,
        v_product.reference, v_product.name, v_uid
      );

      update public.products
      set quantity = quantity + abs(v_delta)
      where id = v_product.id;
    end if;
  end loop;

  -- Remplace les lignes (prix et libellés figés à la nouvelle saisie).
  delete from public.sale_items where sale_id = v_sale.id;

  for i in 1 .. v_line_count loop
    select * into v_product
    from public.products
    where id = v_product_ids[i] and user_id = v_uid;

    insert into public.sale_items (
      sale_id, product_id, product_reference_snapshot, product_name_snapshot,
      quantity, unit_price, line_total
    ) values (
      v_sale.id, v_product_ids[i], v_product.reference, v_product.name,
      v_quantities[i], v_prices[i], round(v_quantities[i] * v_prices[i], 2)
    );
  end loop;

  -- Mise à jour de l'en-tête : le garde de clôture (0010) s'applique ici.
  update public.sales
  set client_id       = p_client_id,
      sale_date       = v_sale_date,
      subtotal        = v_subtotal,
      discount_amount = v_discount,
      total_amount    = v_total,
      comment         = nullif(trim(coalesce(p_comment, '')), '')
  where id = v_sale.id
  returning * into v_sale;

  perform public.refresh_sale_payment_status(v_sale.id);

  select * into v_sale from public.sales where id = v_sale.id;
  return v_sale;
end;
$$;

revoke all on function public.update_sale(uuid, uuid, date, jsonb, text, numeric) from public, anon;
grant execute on function public.update_sale(uuid, uuid, date, jsonb, text, numeric) to authenticated;

notify pgrst, 'reload schema';
