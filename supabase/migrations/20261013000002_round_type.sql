-- Round type controls how a round's points combine with the running total:
--   normal     -> total + points
--   multiplier -> total * points
--   divider    -> total / points
ALTER TABLE rounds
  ADD COLUMN IF NOT EXISTS round_type TEXT NOT NULL DEFAULT 'normal'
  CHECK (round_type IN ('normal', 'multiplier', 'divider'));
