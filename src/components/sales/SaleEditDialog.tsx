import { useId, useMemo, useState } from 'react'
import { useFieldArray, useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Loader2, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react'
import type { Product, SaleBalance, SaleItem } from '../../types/database'
import {
  computeSubtotal,
  saleEditSchema,
  type SaleEditFormPayload,
  type SaleEditFormValues,
} from '../../schemas/sale'
import { parseNumberInput } from '../../schemas/common'
import { useSaleMutations } from '../../hooks/useSales'
import { useActiveProducts } from '../../hooks/useProducts'
import { useClientOptions } from '../../hooks/useClients'
import { supabaseErrorMessage } from '../../lib/supabase'
import { cn, formatAmount, formatQuantity } from '../../lib/utils'
import { useToast } from '../ui/toast'
import { Modal, ModalIcon } from '../ui/dialog'
import { Button } from '../ui/button'
import { Combobox } from '../ui/combobox'
import { FormField } from '../ui/form-field'
import { Input } from '../ui/input'
import { Textarea } from '../ui/textarea'
import { PaymentStatusBadge } from './status-badges'

export interface SaleEditDialogProps {
  sale: SaleBalance
  items: SaleItem[]
  onClose: () => void
}

function lineTotal(quantity: string | number, unitPrice: string | number): number {
  return Math.round(parseNumberInput(quantity) * parseNumberInput(unitPrice) * 100) / 100
}

const EMPTY_ITEMS: SaleEditFormValues['items'] = []

export function SaleEditDialog({ sale, items, onClose }: SaleEditDialogProps) {
  const toast = useToast()
  const formId = useId()
  const commentId = useId()
  const { update } = useSaleMutations()
  const products = useActiveProducts()
  const clientOptions = useClientOptions()
  const [serverError, setServerError] = useState<string | null>(null)

  /** Quantités déjà sorties sur cette vente : elles restent disponibles pour la modification. */
  const reservedByProduct = useMemo(() => {
    const map = new Map<string, number>()
    for (const item of items) {
      map.set(item.product_id, (map.get(item.product_id) ?? 0) + Number(item.quantity))
    }
    return map
  }, [items])

  const form = useForm<SaleEditFormValues, unknown, SaleEditFormPayload>({
    resolver: zodResolver(saleEditSchema),
    defaultValues: {
      clientId: sale.client_id,
      saleDate: sale.sale_date.slice(0, 10),
      comment: sale.comment ?? '',
      discountAmount: String(sale.discount_amount ?? 0),
      items:
        items.length > 0
          ? items.map((item) => ({
              productId: item.product_id,
              quantity: String(item.quantity),
              unitPrice: String(item.unit_price),
            }))
          : [{ productId: '', quantity: '1', unitPrice: '0' }],
    },
  })

  const { fields, append, remove } = useFieldArray({ control: form.control, name: 'items' })
  const watchedItems = useWatch({ control: form.control, name: 'items' }) ?? EMPTY_ITEMS
  const clientId = useWatch({ control: form.control, name: 'clientId' })
  const discountAmount = useWatch({ control: form.control, name: 'discountAmount' })
  const { errors } = form.formState
  const itemsRootError = (errors.items as unknown as { root?: { message?: string } } | undefined)?.root
    ?.message

  const productOptions = useMemo(() => {
    const list = products.data ?? []
    const byId = new Map(list.map((product) => [product.id, product]))

    // Conserve les produits déjà présents sur la vente même s'ils sont archivés.
    for (const item of items) {
      if (!byId.has(item.product_id)) {
        byId.set(item.product_id, {
          id: item.product_id,
          user_id: sale.user_id,
          reference: item.product_reference_snapshot,
          name: item.product_name_snapshot,
          description: null,
          category: null,
          unit: 'pièce',
          quantity: 0,
          low_stock_threshold: 0,
          sale_price: Number(item.unit_price),
          is_active: false,
          stock_status: 'ok',
          created_by: null,
          created_at: sale.created_at,
          updated_at: sale.updated_at,
        })
      }
    }

    return Array.from(byId.values()).map((product: Product) => {
      const available = Number(product.quantity) + (reservedByProduct.get(product.id) ?? 0)
      return {
        value: product.id,
        label: product.name,
        description: `${product.reference} · ${formatQuantity(available)} ${product.unit} disponible${product.is_active ? '' : ' · archivé'}`,
        aside: <span className="tabular-nums">{formatAmount(product.sale_price)}</span>,
      }
    })
  }, [products.data, items, reservedByProduct, sale])

  const productsById = useMemo(() => {
    const map = new Map<string, Product>()
    for (const option of productOptions) {
      const product = (products.data ?? []).find((item) => item.id === option.value)
      if (product) map.set(product.id, product)
    }
    for (const item of items) {
      if (!map.has(item.product_id)) {
        map.set(item.product_id, {
          id: item.product_id,
          user_id: sale.user_id,
          reference: item.product_reference_snapshot,
          name: item.product_name_snapshot,
          description: null,
          category: null,
          unit: 'pièce',
          quantity: 0,
          low_stock_threshold: 0,
          sale_price: Number(item.unit_price),
          is_active: false,
          stock_status: 'ok',
          created_by: null,
          created_at: sale.created_at,
          updated_at: sale.updated_at,
        })
      }
    }
    return map
  }, [productOptions, products.data, items, sale])

  const usedProductIds = useMemo(
    () => new Set((watchedItems ?? []).map((line) => line.productId).filter(Boolean)),
    [watchedItems],
  )

  const subtotal = computeSubtotal(watchedItems ?? [])
  const discount = Math.min(parseNumberInput(discountAmount), subtotal)
  const netTotal = Math.round((subtotal - discount) * 100) / 100
  const paidAmount = Number(sale.paid_amount ?? 0)
  const belowPaid = netTotal < paidAmount
  const previewStatus =
    netTotal <= 0 || paidAmount >= netTotal ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid'

  const addLine = () => append({ productId: '', quantity: '1', unitPrice: '0' })

  const onProductChange = (index: number, productId: string) => {
    const product = productsById.get(productId)
    form.setValue(`items.${index}.productId`, productId, { shouldDirty: true })
    if (product) {
      form.setValue(`items.${index}.unitPrice`, String(product.sale_price), { shouldDirty: true })
    }
  }

  const onSubmit = form.handleSubmit(async (values) => {
    setServerError(null)
    if (values.discountAmount > computeSubtotal(values.items)) return
    if (Math.round((computeSubtotal(values.items) - values.discountAmount) * 100) / 100 < paidAmount) {
      setServerError(
        `Le montant net ne peut pas être inférieur au total déjà encaissé (${formatAmount(paidAmount)}). Annulez d’abord un paiement ou augmentez la vente.`,
      )
      return
    }

    try {
      await update.mutateAsync({
        saleId: sale.id,
        clientId: values.clientId,
        saleDate: values.saleDate,
        comment: values.comment,
        discountAmount: values.discountAmount,
        items: values.items.map((line) => ({
          productId: line.productId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
        })),
      })
      toast.success('Vente modifiée. Le stock a été ajusté.')
      onClose()
    } catch (error) {
      setServerError(supabaseErrorMessage(error))
    }
  })

  const isPending = update.isPending

  return (
    <Modal
      open
      size="lg"
      onClose={isPending ? () => undefined : onClose}
      title={`Modifier ${sale.reference}`}
      icon={
        <ModalIcon>
          <Pencil className="size-5" />
        </ModalIcon>
      }
      description="Articles, quantités, prix et remise. Les paiements déjà enregistrés ne sont pas modifiés."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={isPending}>
            Annuler
          </Button>
          <Button type="submit" form={formId} disabled={isPending || belowPaid}>
            {isPending ? <Loader2 className="size-4 animate-spin" /> : null}
            Enregistrer les modifications
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(event) => void onSubmit(event)} noValidate className="space-y-6">
        {serverError ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm text-danger">
            {serverError}
          </p>
        ) : null}

        {paidAmount > 0 ? (
          <p className="rounded-lg border border-primary/25 bg-primary-soft p-3 text-sm text-foreground">
            Déjà encaissé : <strong className="tabular-nums">{formatAmount(paidAmount)}</strong>. Le nouveau montant
            net doit rester au moins égal à ce total. Pour baisser davantage, annulez d’abord un paiement.
          </p>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <FormField label="Client" htmlFor="edit-sale-client" required error={errors.clientId?.message}>
            <Combobox
              id="edit-sale-client"
              options={(clientOptions.data ?? []).map((client) => ({
                value: client.id,
                label: client.name,
                description: client.code,
                aside:
                  client.balance_due > 0 ? (
                    <span className="tabular-nums text-danger">{formatAmount(client.balance_due)}</span>
                  ) : null,
              }))}
              value={clientId}
              onChange={(value) => form.setValue('clientId', value, { shouldDirty: true })}
              placeholder={clientOptions.isLoading ? 'Chargement des clients…' : 'Rechercher un client…'}
              emptyText="Aucun client ne correspond à la recherche"
              disabled={clientOptions.isLoading}
              invalid={Boolean(errors.clientId)}
            />
          </FormField>

          <FormField label="Date de vente" htmlFor="edit-sale-date" required error={errors.saleDate?.message}>
            <Input
              id="edit-sale-date"
              type="date"
              aria-invalid={Boolean(errors.saleDate)}
              {...form.register('saleDate')}
            />
          </FormField>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-semibold text-foreground">Articles</p>
            <Button variant="outline" size="sm" onClick={addLine}>
              <Plus className="size-3.5" />
              Ajouter un produit
            </Button>
          </div>

          {itemsRootError ? (
            <p role="alert" className="text-xs font-medium text-danger">
              {itemsRootError}
            </p>
          ) : null}

          <div className="space-y-3">
            {fields.map((field, index) => {
              const line = watchedItems?.[index]
              const quantity = line?.quantity ?? '1'
              const unitPrice = line?.unitPrice ?? '0'
              const product = line?.productId ? productsById.get(line.productId) : undefined
              const available = product
                ? Number(product.quantity) + (reservedByProduct.get(product.id) ?? 0)
                : 0
              const shortage = product ? parseNumberInput(quantity) > available : false

              return (
                <div
                  key={field.id}
                  className={cn(
                    'grid gap-3 rounded-xl border bg-muted/30 p-3 sm:grid-cols-[minmax(0,2.4fr)_minmax(0,1fr)_minmax(0,1fr)_auto]',
                    shortage ? 'border-warning/50' : 'border-border',
                  )}
                >
                  <FormField
                    label="Produit"
                    htmlFor={`edit-sale-item-${index}`}
                    error={errors.items?.[index]?.productId?.message}
                  >
                    <Combobox
                      id={`edit-sale-item-${index}`}
                      options={productOptions.filter(
                        (option) => !usedProductIds.has(option.value) || option.value === line?.productId,
                      )}
                      value={line?.productId ?? ''}
                      onChange={(value) => onProductChange(index, value)}
                      placeholder="Rechercher un produit…"
                      emptyText="Tous les produits sont déjà dans la vente"
                      invalid={Boolean(errors.items?.[index]?.productId)}
                    />
                  </FormField>

                  <FormField
                    label={product ? `Quantité (${product.unit})` : 'Quantité'}
                    htmlFor={`edit-sale-qty-${index}`}
                    error={errors.items?.[index]?.quantity?.message}
                  >
                    <Input
                      id={`edit-sale-qty-${index}`}
                      inputMode="decimal"
                      className="tabular-nums"
                      aria-invalid={Boolean(errors.items?.[index]?.quantity)}
                      {...form.register(`items.${index}.quantity`)}
                    />
                  </FormField>

                  <FormField
                    label="Prix unitaire"
                    htmlFor={`edit-sale-price-${index}`}
                    error={errors.items?.[index]?.unitPrice?.message}
                  >
                    <Input
                      id={`edit-sale-price-${index}`}
                      inputMode="decimal"
                      className="tabular-nums"
                      aria-invalid={Boolean(errors.items?.[index]?.unitPrice)}
                      {...form.register(`items.${index}.unitPrice`)}
                    />
                  </FormField>

                  <div className="flex items-end justify-between gap-2">
                    <div className="pb-2 text-end">
                      <p className="text-xs text-muted-foreground">Total ligne</p>
                      <p className="text-sm font-semibold tabular-nums text-foreground">
                        {formatAmount(lineTotal(quantity, unitPrice))}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 text-danger hover:bg-danger-soft hover:text-danger"
                      title="Retirer la ligne"
                      aria-label={`Retirer la ligne ${index + 1}`}
                      disabled={fields.length === 1}
                      onClick={() => remove(index)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>

                  {shortage && product ? (
                    <p className="flex items-center gap-1.5 text-xs font-medium text-warning sm:col-span-full">
                      <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                      Stock insuffisant — disponible : {formatQuantity(available)} {product.unit}.
                    </p>
                  ) : null}
                </div>
              )
            })}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-muted/40 p-4">
          <dl className="space-y-2 text-sm">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">Montant brut</dt>
              <dd className="tabular-nums text-foreground">{formatAmount(subtotal)}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">
                <label htmlFor="edit-sale-discount">Remise</label>
              </dt>
              <dd className="flex items-center gap-2">
                <Input
                  id="edit-sale-discount"
                  inputMode="decimal"
                  className="h-8 w-32 tabular-nums"
                  aria-invalid={Boolean(errors.discountAmount)}
                  {...form.register('discountAmount')}
                />
                <span className="text-xs text-muted-foreground">Ar</span>
              </dd>
            </div>
            {errors.discountAmount ? (
              <p role="alert" className="text-xs font-medium text-danger">
                {errors.discountAmount.message}
              </p>
            ) : null}
            <div className="flex items-center justify-between gap-3 border-t border-border pt-2">
              <dt className="font-semibold text-foreground">Montant net</dt>
              <dd className="text-base font-semibold tabular-nums text-foreground">{formatAmount(netTotal)}</dd>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground tabular-nums">
              <span>
                Encaissé : <strong className="text-foreground">{formatAmount(paidAmount)}</strong> · reste dû{' '}
                <strong className={Math.max(0, netTotal - paidAmount) > 0 ? 'text-danger' : 'text-foreground'}>
                  {formatAmount(Math.max(0, netTotal - paidAmount))}
                </strong>
              </span>
              {subtotal > 0 ? <PaymentStatusBadge status={previewStatus} /> : null}
            </div>
            {belowPaid ? (
              <p role="alert" className="flex items-center gap-1.5 text-xs font-medium text-danger">
                <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                Net inférieur à l’encaissé ({formatAmount(paidAmount)}).
              </p>
            ) : null}
          </dl>
        </div>

        <FormField
          label="Commentaire"
          htmlFor={commentId}
          error={errors.comment?.message}
          hint="Facultatif — note interne sur la vente."
        >
          <Textarea id={commentId} rows={2} maxLength={500} {...form.register('comment')} />
        </FormField>
      </form>
    </Modal>
  )
}
