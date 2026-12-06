-- Restricted users: turn silently-ignored writes into explicit errors.
--
-- The restrictive RLS policies added in 20261206000000 made UPDATE/DELETE
-- by a restricted user simply match no rows: no error, nothing changed, and
-- the app reported success ("Booking deleted", "Revenue updated", ...).
-- Replace them with BEFORE triggers that raise a clear message instead.
-- (RLS USING filters rows before BEFORE triggers run, so the restrictive
-- policies have to go for the triggers to fire.)

CREATE OR REPLACE FUNCTION public.reject_restricted_user_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_restricted_user() THEN
    RAISE EXCEPTION 'The user cannot perform the action. Contact the administrator.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

-- Revenue & Invoicing: read-only (insert, update and delete all rejected).
DROP POLICY IF EXISTS "Restricted users cannot insert revenue" ON revenue_invoicing;
DROP POLICY IF EXISTS "Restricted users cannot update revenue" ON revenue_invoicing;
DROP POLICY IF EXISTS "Restricted users cannot delete revenue" ON revenue_invoicing;

DROP TRIGGER IF EXISTS trg_restricted_revenue_write ON revenue_invoicing;
CREATE TRIGGER trg_restricted_revenue_write
  BEFORE INSERT OR UPDATE OR DELETE ON revenue_invoicing
  FOR EACH ROW EXECUTE FUNCTION public.reject_restricted_user_write();

-- Bookings: no delete.
DROP POLICY IF EXISTS "Restricted users cannot delete bookings" ON bookings;

DROP TRIGGER IF EXISTS trg_restricted_booking_delete ON bookings;
CREATE TRIGGER trg_restricted_booking_delete
  BEFORE DELETE ON bookings
  FOR EACH ROW EXECUTE FUNCTION public.reject_restricted_user_write();

-- Expenses: no delete.
DROP POLICY IF EXISTS "Restricted users cannot delete expenses" ON expenses;

DROP TRIGGER IF EXISTS trg_restricted_expense_delete ON expenses;
CREATE TRIGGER trg_restricted_expense_delete
  BEFORE DELETE ON expenses
  FOR EACH ROW EXECUTE FUNCTION public.reject_restricted_user_write();
