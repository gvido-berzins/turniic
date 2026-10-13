-- Allow fractional round points (up to 2 decimal places).
-- Existing integer values convert losslessly.
ALTER TABLE scores
  ALTER COLUMN points TYPE NUMERIC(10, 2) USING points::NUMERIC(10, 2);
