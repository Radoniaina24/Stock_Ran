import { describe, expect, it } from 'vitest'
import { saleEditSchema } from './sale'

describe('saleEditSchema', () => {
  const valid = {
    clientId: 'c1',
    saleDate: '2026-03-01',
    comment: '',
    discountAmount: '0',
    items: [{ productId: 'p1', quantity: '2', unitPrice: '1500' }],
  }

  it('accepte une modification valide', () => {
    const result = saleEditSchema.safeParse(valid)
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.items[0]!.quantity).toBe(2)
      expect(result.data.items[0]!.unitPrice).toBe(1500)
    }
  })

  it('refuse une remise supérieure au brut', () => {
    const result = saleEditSchema.safeParse({ ...valid, discountAmount: '4000' })
    expect(result.success).toBe(false)
  })

  it('refuse un produit en double', () => {
    const result = saleEditSchema.safeParse({
      ...valid,
      items: [
        { productId: 'p1', quantity: '1', unitPrice: '100' },
        { productId: 'p1', quantity: '2', unitPrice: '100' },
      ],
    })
    expect(result.success).toBe(false)
  })

  it('n’exige aucun champ de paiement', () => {
    expect(saleEditSchema.safeParse(valid).success).toBe(true)
  })
})
