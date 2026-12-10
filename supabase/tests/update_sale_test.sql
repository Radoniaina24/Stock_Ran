-- =====================================================================
-- Tests de update_sale (modification articles / quantités / remise)
-- Prérequis : migrations 0001 -> 0012.
-- Le script est ANNULÉ à la fin (ROLLBACK).
-- =====================================================================

begin;

do $$
declare
  v_user    uuid := '77777777-7777-4777-8777-777777777778';
  v_client  uuid;
  v_riz     uuid;
  v_huile   uuid;
  v_sale    public.sales%rowtype;
  v_paid    numeric;
  v_qty     numeric;
  v_raised  boolean;
  v_msg     text;
  v_count   integer;
begin
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  ) values (
    '00000000-0000-0000-0000-000000000000', v_user, 'authenticated', 'authenticated',
    'update-sale@example.com', crypt('password', gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}', '{}', now(), now()
  );

  -- Espace isolé : le compte ne doit pas être rattaché à un autre propriétaire.
  delete from public.workspace_members where user_id = v_user or owner_id = v_user;

  perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  insert into public.products (user_id, reference, name, unit, quantity, low_stock_threshold, sale_price)
  values (v_user, 'RIZ-U', 'Riz', 'kg', 100, 10, 3000) returning id into v_riz;
  insert into public.products (user_id, reference, name, unit, quantity, low_stock_threshold, sale_price)
  values (v_user, 'HUI-U', 'Huile', 'litre', 50, 5, 9000) returning id into v_huile;
  insert into public.clients (user_id, name) values (v_user, 'Client U') returning id into v_client;

  -- Vente initiale : 10 kg riz, remise 0, acompte 10 000
  v_sale := public.create_sale(
    v_client, date '2026-03-01',
    jsonb_build_array(jsonb_build_object('product_id', v_riz, 'quantity', 10, 'unit_price', 3000)),
    null, 0, 10000, 'cash'
  );
  if (select quantity from public.products where id = v_riz) <> 90 then
    raise exception 'ÉCHEC : stock initial attendu 90.';
  end if;

  -- #1 Augmenter la quantité (10 -> 12) : stock -2, net 36 000, payé 10 000
  v_sale := public.update_sale(
    v_sale.id, v_client, date '2026-03-01',
    jsonb_build_array(jsonb_build_object('product_id', v_riz, 'quantity', 12, 'unit_price', 3000)),
    'Corrigé', 0
  );
  if v_sale.total_amount <> 36000 or v_sale.comment <> 'Corrigé' then
    raise exception 'ÉCHEC (#1) : totaux après hausse incorrects (%).', v_sale.total_amount;
  end if;
  if (select quantity from public.products where id = v_riz) <> 88 then
    raise exception 'ÉCHEC (#1) : stock riz attendu 88, obtenu %.', (select quantity from public.products where id = v_riz);
  end if;

  -- #2 Remplacer par riz + huile, diminuer riz, ajouter remise
  v_sale := public.update_sale(
    v_sale.id, v_client, date '2026-03-01',
    jsonb_build_array(
      jsonb_build_object('product_id', v_riz, 'quantity', 5, 'unit_price', 3000),
      jsonb_build_object('product_id', v_huile, 'quantity', 2, 'unit_price', 9000)
    ),
    null, 1000
  );
  -- brut 15 000 + 18 000 = 33 000 ; net 32 000
  if v_sale.subtotal <> 33000 or v_sale.discount_amount <> 1000 or v_sale.total_amount <> 32000 then
    raise exception 'ÉCHEC (#2) : montants incorrects (brut %, net %).', v_sale.subtotal, v_sale.total_amount;
  end if;
  -- riz : 88 + (12-5) = 95 ; huile : 50 - 2 = 48
  if (select quantity from public.products where id = v_riz) <> 95
     or (select quantity from public.products where id = v_huile) <> 48 then
    raise exception 'ÉCHEC (#2) : stocks incorrects (riz %, huile %).',
      (select quantity from public.products where id = v_riz),
      (select quantity from public.products where id = v_huile);
  end if;
  if (select count(*) from public.sale_items where sale_id = v_sale.id) <> 2 then
    raise exception 'ÉCHEC (#2) : nombre de lignes incorrect.';
  end if;

  -- Les paiements n'ont pas bougé
  select coalesce(sum(amount), 0) into v_paid
  from public.payments where sale_id = v_sale.id and status = 'validated';
  if v_paid <> 10000 then
    raise exception 'ÉCHEC (#2) : un paiement a été modifié (%).', v_paid;
  end if;
  if (select payment_status from public.sale_balances where id = v_sale.id) <> 'partial' then
    raise exception 'ÉCHEC (#2) : statut de paiement attendu partial.';
  end if;

  -- #3 Refus si net < encaissé (net 5 000 < 10 000 payés)
  v_raised := false;
  begin
    perform public.update_sale(
      v_sale.id, v_client, date '2026-03-01',
      jsonb_build_array(jsonb_build_object('product_id', v_riz, 'quantity', 1, 'unit_price', 3000)),
      null, 0
    );
  exception when others then
    v_raised := true;
    v_msg := sqlerrm;
  end;
  if not v_raised or v_msg not like '%encaissé%' then
    raise exception 'ÉCHEC (#3) : baisse sous l''encaissé acceptée (%).', v_msg;
  end if;
  if (select quantity from public.products where id = v_riz) <> 95 then
    raise exception 'ÉCHEC (#3) : le stock a changé malgré le refus.';
  end if;

  -- #4 Refus stock insuffisant
  v_raised := false;
  begin
    perform public.update_sale(
      v_sale.id, v_client, date '2026-03-01',
      jsonb_build_array(jsonb_build_object('product_id', v_huile, 'quantity', 100, 'unit_price', 9000)),
      null, 0
    );
  exception when others then
    v_raised := true;
  end;
  if not v_raised then
    raise exception 'ÉCHEC (#4) : stock insuffisant non refusé.';
  end if;

  -- #5 Vente annulée non modifiable
  perform public.cancel_sale(v_sale.id, 'test');
  v_raised := false;
  begin
    perform public.update_sale(
      v_sale.id, v_client, date '2026-03-01',
      jsonb_build_array(jsonb_build_object('product_id', v_riz, 'quantity', 1, 'unit_price', 3000)),
      null, 0
    );
  exception when others then
    v_raised := true;
  end;
  if not v_raised then
    raise exception 'ÉCHEC (#5) : vente annulée modifiable.';
  end if;

  -- #6 Nouvelle vente + clôture : modification refusée
  v_sale := public.create_sale(
    v_client, date '2026-03-02',
    jsonb_build_array(jsonb_build_object('product_id', v_riz, 'quantity', 2, 'unit_price', 3000)),
    null, 0, 0, 'cash'
  );
  perform public.close_daily_invoice(date '2026-03-02');
  v_raised := false;
  begin
    perform public.update_sale(
      v_sale.id, v_client, date '2026-03-02',
      jsonb_build_array(jsonb_build_object('product_id', v_riz, 'quantity', 3, 'unit_price', 3000)),
      null, 0
    );
  exception when others then
    v_raised := true;
    v_msg := sqlerrm;
  end;
  if not v_raised or v_msg not like '%clôturée%' then
    raise exception 'ÉCHEC (#6) : journée clôturée modifiable (%).', v_msg;
  end if;

  -- #7 Mouvements de modification tracés (sur la 1re vente avant annulation)
  select count(*) into v_count
  from public.stock_movements
  where reason = 'modification de vente' and user_id = v_user;
  if v_count < 1 then
    raise exception 'ÉCHEC (#7) : aucun mouvement « modification de vente ».';
  end if;

  raise notice 'OK : update_sale validé.';
end;
$$;

rollback;
