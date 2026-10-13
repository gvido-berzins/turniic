// Points are stored as NUMERIC(10, 2). Summing them as JS floats can produce
// artifacts like 0.1 + 0.2 = 0.30000000000000004, so round every sum.
export function roundPoints(value: number): number {
  return Math.round(value * 100) / 100
}

export function sumPoints(values: number[]): number {
  return roundPoints(values.reduce((sum, v) => sum + v, 0))
}

// Parses user input, accepting either "." or "," as the decimal separator.
// Returns null for input that isn't a complete number yet.
export function parsePoints(input: string): number | null {
  const normalized = input.trim().replace(',', '.')
  if (!/^(\d+\.?\d{0,2}|\.\d{1,2})$/.test(normalized)) return null
  return roundPoints(parseFloat(normalized))
}

export type RoundType = 'normal' | 'multiplier' | 'divider'

type RoundLike = { id?: string; round_number: number; round_type?: RoundType | null }

// Applies rounds in round_number order: normal rounds add to the running
// total, multiplier/divider rounds scale it by the points scored that round.
// A participant with no score in a round is unaffected by it, so a missing
// entry in a multiplier round doesn't wipe their total to 0.
export function computeTotal(
  rounds: RoundLike[],
  scores: Array<{ round_id: string; points: number }>
): number {
  const pointsByRound = new Map(scores.map(s => [s.round_id, s.points]))
  let total = 0
  for (const round of [...rounds].sort((a, b) => a.round_number - b.round_number)) {
    const points = pointsByRound.get(round.id!)
    if (points === undefined) continue
    if (round.round_type === 'multiplier') total *= points
    else if (round.round_type === 'divider') total = points === 0 ? total : total / points
    else total += points
    total = roundPoints(total)
  }
  return total
}

export function roundTypeSymbol(type: RoundType | null | undefined): string {
  if (type === 'multiplier') return '×'
  if (type === 'divider') return '÷'
  return ''
}

export const ROUND_TYPE_LABELS: Record<RoundType, string> = {
  normal: 'Parasts (+)',
  multiplier: 'Reizinātājs (×)',
  divider: 'Dalītājs (÷)',
}
