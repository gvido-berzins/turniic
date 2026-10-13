import { ROUND_TYPE_LABELS, type RoundType } from '@/lib/points'

const ROUND_TYPES: RoundType[] = ['normal', 'multiplier', 'divider']

export function RoundTypePicker({ value, onChange }: { value: RoundType; onChange: (type: RoundType) => void }) {
  return (
    <div className="mb-4">
      <span className="block text-black font-medium mb-2">Raunda tips</span>
      <div className="grid grid-cols-3 gap-2" role="radiogroup">
        {ROUND_TYPES.map(type => (
          <button
            key={type}
            type="button"
            role="radio"
            aria-checked={value === type}
            onClick={() => onChange(type)}
            className={`min-h-12 rounded-lg border px-2 py-2 text-sm font-medium transition-colors ${
              value === type
                ? 'bg-red-600 border-red-600 text-white'
                : 'bg-white border-black text-black hover:bg-gray-100'
            }`}
          >
            {ROUND_TYPE_LABELS[type]}
          </button>
        ))}
      </div>
      {value !== 'normal' && (
        <p className="text-sm text-gray-600 mt-2">
          {value === 'multiplier'
            ? 'Kopsumma no iepriekšējiem raundiem tiek reizināta ar šajā raundā ievadīto skaitli.'
            : 'Kopsumma no iepriekšējiem raundiem tiek dalīta ar šajā raundā ievadīto skaitli.'}
        </p>
      )}
    </div>
  )
}
