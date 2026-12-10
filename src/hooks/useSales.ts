import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'
import { useAuth } from './useAuth'
import { invalidateSalesQueries } from './salesQueries'
import type { SaleBalance, SaleFilters, SaleItem, SalesOverview } from '../types/database'
import { summarizeSales, type SaleSummary } from '../lib/sales'
import {
  cancelSale,
  createSale,
  fetchSaleSummaryRows,
  getSale,
  listOpenSales,
  listSaleItems,
  listSales,
  updateSale,
  type CreateSaleInput,
  type UpdateSaleInput,
} from '../services/sales'
import { fetchSalesOverview } from '../services/dashboard'

export function useSales(
  filters: SaleFilters,
  page = 1,
  pageSize = 20,
): UseQueryResult<{ data: SaleBalance[]; total: number }> {
  const { workspaceId } = useAuth()
  const userId = workspaceId ?? ''

  return useQuery({
    queryKey: ['sales', userId, filters, page, pageSize],
    enabled: Boolean(userId),
    placeholderData: keepPreviousData,
    queryFn: () => listSales(userId, filters, { page, pageSize }),
  })
}

/** Compteurs par onglet et montants pour les filtres courants (hors statut). */
export function useSaleSummary(filters: SaleFilters): UseQueryResult<SaleSummary> {
  const { workspaceId } = useAuth()
  const userId = workspaceId ?? ''
  const { search, clientId, from, to } = filters

  return useQuery({
    queryKey: ['sales', userId, 'summary', { search, clientId, from, to }],
    enabled: Boolean(userId),
    placeholderData: keepPreviousData,
    queryFn: async () => summarizeSales(await fetchSaleSummaryRows(userId, filters)),
  })
}

export function useSale(saleId: string | undefined): UseQueryResult<SaleBalance> {
  const { workspaceId } = useAuth()
  const userId = workspaceId ?? ''

  return useQuery({
    queryKey: ['sales', userId, 'detail', saleId],
    enabled: Boolean(userId && saleId),
    queryFn: () => getSale(userId, saleId!),
  })
}

export function useSaleItems(saleId: string | undefined): UseQueryResult<SaleItem[]> {
  const { workspaceId } = useAuth()
  const userId = workspaceId ?? ''

  return useQuery({
    queryKey: ['sales', userId, 'items', saleId],
    enabled: Boolean(userId && saleId),
    queryFn: () => listSaleItems(saleId!),
  })
}

/** Ventes restant à encaisser (page Créances clients). */
export function useOpenSales(): UseQueryResult<SaleBalance[]> {
  const { workspaceId } = useAuth()
  const userId = workspaceId ?? ''

  return useQuery({
    queryKey: ['sales', userId, 'open'],
    enabled: Boolean(userId),
    queryFn: () => listOpenSales(userId),
  })
}

export function useSalesOverview(): UseQueryResult<SalesOverview> {
  const { workspaceId } = useAuth()
  const userId = workspaceId ?? ''

  return useQuery({
    queryKey: ['dashboard', userId, 'sales-overview'],
    enabled: Boolean(userId),
    queryFn: () => fetchSalesOverview(),
  })
}

export function useSaleMutations() {
  const queryClient = useQueryClient()

  const invalidate = () => invalidateSalesQueries(queryClient)

  const create = useMutation({
    mutationFn: (input: CreateSaleInput) => createSale(input),
    onSuccess: invalidate,
  })

  const cancel = useMutation({
    mutationFn: ({ saleId, comment }: { saleId: string; comment: string | null }) =>
      cancelSale(saleId, comment),
    onSuccess: invalidate,
  })

  const update = useMutation({
    mutationFn: (input: UpdateSaleInput) => updateSale(input),
    onSuccess: invalidate,
  })

  return { create, cancel, update }
}
