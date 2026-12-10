import type { StockMovement } from '../types/database'

/** Extrait la référence de vente (VTE-0001) d'un commentaire de mouvement. */
export function extractSaleReference(comment: string | null | undefined): string | null {
  if (!comment) return null
  const match = /\b(VTE-\d+)\b/i.exec(comment)
  return match ? match[1]!.toUpperCase() : null
}

/** Libellé client pour un mouvement lié à une vente. */
export function movementClientLabel(movement: Pick<StockMovement, 'client_name' | 'client_code'>): string | null {
  if (!movement.client_name) return null
  return movement.client_code ? `${movement.client_name} (${movement.client_code})` : movement.client_name
}

/**
 * Sous-titre affiché sous le motif : client · référence de vente,
 * ou le commentaire brut pour les autres mouvements.
 */
export function movementContextLabel(movement: StockMovement): string | null {
  const client = movementClientLabel(movement)
  if (client && movement.sale_reference) return `${client} · ${movement.sale_reference}`
  if (client) return client
  if (movement.sale_reference) return movement.sale_reference
  return movement.comment
}
