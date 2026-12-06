-- Restricted users (first one: Karo) + expense audit trail.
--
-- A "restricted" user is an agent with tighter write permissions:
--   * Bookings: can create; can edit only while the booking is not BLOCKED;
--     can never delete; can never change Owner Invoice, CA Inv/Coll &
--     Settlement or Expenses (inv_exp_done) task fields.
--   * Guest check-in data / police photo / booking attachments: only while
--     the booking is not BLOCKED.
--   * Revenue & Invoicing: read-only (no insert/update/delete, no uploads).
--   * Expenses: create/edit only INVOICE or PAYMENT expenses that are linked
--     to a booking that is not BLOCKED; never delete.
--
-- A booking is BLOCKED when its status is FINISHED, DONE or CANCELLED *and*
-- its check-out is more than 15 days ago (Europe/Madrid calendar date).
--
-- Admins and non-restricted agents are not affected by any of this, except
-- the expense audit columns, which are filled for everybody.

-- ---------------------------------------------------------------------------
-- Flag + helpers
-- ---------------------------------------------------------------------------

ALTER TABLE users ADD COLUMN IF NOT EXISTS restricted BOOLEAN NOT NULL DEFAULT false;

UPDATE users SET restricted = true WHERE email = 'karo@example.com';

CREATE OR REPLACE FUNCTION public.is_restricted_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((SELECT restricted FROM public.users WHERE id = auth.uid()), false);
$$;
GRANT EXECUTE ON FUNCTION public.is_restricted_user() TO authenticated;

CREATE OR REPLACE FUNCTION public.booking_is_locked(p_status booking_status, p_check_out DATE)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT p_status IN ('FINISHED', 'DONE', 'CANCELLED')
     AND p_check_out < (now() AT TIME ZONE 'Europe/Madrid')::date - 15;
$$;
GRANT EXECUTE ON FUNCTION public.booking_is_locked(booking_status, DATE) TO authenticated;

CREATE OR REPLACE FUNCTION public.booking_id_is_locked(p_booking_id UUID)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT public.booking_is_locked(status, check_out_date) FROM public.bookings WHERE id = p_booking_id),
    false
  );
$$;
GRANT EXECUTE ON FUNCTION public.booking_id_is_locked(UUID) TO authenticated;

-- The exact text the app shows in its popup (it matches on the prefix
-- "Blocked booking").
CREATE OR REPLACE FUNCTION public.raise_blocked_booking()
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Blocked booking since it has more than 15 days from the checkout. Contact the administrator to make any modification on these records.'
    USING ERRCODE = 'P0001';
END;
$$;

-- ---------------------------------------------------------------------------
-- Bookings
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enforce_restricted_booking_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_restricted_user() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF public.booking_is_locked(OLD.status, OLD.check_out_date) THEN
      PERFORM public.raise_blocked_booking();
    END IF;

    IF NEW.platform_invoice IS DISTINCT FROM OLD.platform_invoice
       OR NEW.platform_invoice_date IS DISTINCT FROM OLD.platform_invoice_date
       OR NEW.final_liquidation IS DISTINCT FROM OLD.final_liquidation
       OR NEW.final_liquidation_date IS DISTINCT FROM OLD.final_liquidation_date
       OR NEW.final_liquidation_file IS DISTINCT FROM OLD.final_liquidation_file
       OR NEW.inv_exp_done IS DISTINCT FROM OLD.inv_exp_done THEN
      RAISE EXCEPTION 'You are not allowed to change Owner Invoice, CA Inv/Coll & Settlement or Expenses. Contact the administrator.';
    END IF;
  ELSE -- INSERT
    IF NEW.platform_invoice = 'SENT'
       OR NEW.platform_invoice_date IS NOT NULL
       OR NEW.final_liquidation = 'SENT'
       OR NEW.final_liquidation_date IS NOT NULL
       OR NEW.final_liquidation_file IS NOT NULL
       OR COALESCE(NEW.inv_exp_done, false) THEN
      RAISE EXCEPTION 'You are not allowed to change Owner Invoice, CA Inv/Coll & Settlement or Expenses. Contact the administrator.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_restricted_booking_write ON bookings;
CREATE TRIGGER trg_restricted_booking_write
  BEFORE INSERT OR UPDATE ON bookings
  FOR EACH ROW EXECUTE FUNCTION public.enforce_restricted_booking_write();

DROP POLICY IF EXISTS "Restricted users cannot delete bookings" ON bookings;
CREATE POLICY "Restricted users cannot delete bookings" ON bookings
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (NOT public.is_restricted_user());

-- ---------------------------------------------------------------------------
-- Guest check-in travellers (police registration)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enforce_restricted_booking_guests_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_restricted_user() THEN
    IF (TG_OP <> 'INSERT' AND public.booking_id_is_locked(OLD.booking_id))
       OR (TG_OP <> 'DELETE' AND public.booking_id_is_locked(NEW.booking_id)) THEN
      PERFORM public.raise_blocked_booking();
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_restricted_booking_guests_write ON booking_guests;
CREATE TRIGGER trg_restricted_booking_guests_write
  BEFORE INSERT OR UPDATE OR DELETE ON booking_guests
  FOR EACH ROW EXECUTE FUNCTION public.enforce_restricted_booking_guests_write();

-- ---------------------------------------------------------------------------
-- Revenue & Invoicing: read-only for restricted users
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "Restricted users cannot insert revenue" ON revenue_invoicing;
CREATE POLICY "Restricted users cannot insert revenue" ON revenue_invoicing
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (NOT public.is_restricted_user());

DROP POLICY IF EXISTS "Restricted users cannot update revenue" ON revenue_invoicing;
CREATE POLICY "Restricted users cannot update revenue" ON revenue_invoicing
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (NOT public.is_restricted_user());

DROP POLICY IF EXISTS "Restricted users cannot delete revenue" ON revenue_invoicing;
CREATE POLICY "Restricted users cannot delete revenue" ON revenue_invoicing
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (NOT public.is_restricted_user());

-- ---------------------------------------------------------------------------
-- Expenses: audit trail (everyone) + restrictions
-- ---------------------------------------------------------------------------

ALTER TABLE expenses
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES users(id) ON DELETE SET NULL;

-- Existing expenses were never stamped with a creator: attribute them to the
-- admin account. Done before the trigger exists, which would otherwise keep
-- created_by unchanged on UPDATE.
UPDATE expenses
SET created_by = (SELECT id FROM users WHERE email = 'admin@example.com')
WHERE created_by IS NULL;

CREATE OR REPLACE FUNCTION public.check_restricted_expense(
  p_type expense_type_enum,
  p_booking_id UUID
)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_type NOT IN ('INVOICE', 'PAYMENT') THEN
    RAISE EXCEPTION 'You can only create or edit Invoice or Payment expenses.';
  END IF;
  IF p_booking_id IS NULL THEN
    RAISE EXCEPTION 'Expenses must be linked to a booking.';
  END IF;
  IF public.booking_id_is_locked(p_booking_id) THEN
    PERFORM public.raise_blocked_booking();
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.expenses_audit_and_restrict()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_restricted_user() THEN
    IF TG_OP = 'UPDATE' THEN
      PERFORM public.check_restricted_expense(OLD.expense_type, OLD.booking_id);
    END IF;
    PERFORM public.check_restricted_expense(NEW.expense_type, NEW.booking_id);
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.created_by := COALESCE(auth.uid(), NEW.created_by);
    NEW.created_at := now();
    NEW.updated_by := NULL;
    NEW.updated_at := now();
  ELSE
    NEW.created_by := OLD.created_by;
    NEW.created_at := OLD.created_at;
    NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
    NEW.updated_at := now();
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_expenses_audit_and_restrict ON expenses;
CREATE TRIGGER trg_expenses_audit_and_restrict
  BEFORE INSERT OR UPDATE ON expenses
  FOR EACH ROW EXECUTE FUNCTION public.expenses_audit_and_restrict();

DROP POLICY IF EXISTS "Restricted users cannot delete expenses" ON expenses;
CREATE POLICY "Restricted users cannot delete expenses" ON expenses
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (NOT public.is_restricted_user());

-- Agents can only read their own users row, so expose just the display
-- names for the "Created by / Last edited by" labels.
CREATE OR REPLACE FUNCTION public.get_user_display_names()
RETURNS TABLE (id UUID, name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.id, COALESCE(u.full_name, u.username, u.email)
  FROM public.users u
  WHERE public.is_registered_user();
$$;
GRANT EXECUTE ON FUNCTION public.get_user_display_names() TO authenticated;

-- ---------------------------------------------------------------------------
-- Storage: restricted users' uploads / removals
-- ---------------------------------------------------------------------------
-- Paths are "<booking id>/..." for police-registrations and
-- booking-attachments, and "<expense id>/..." for expense-attachments.

CREATE OR REPLACE FUNCTION public.storage_write_allowed(p_bucket TEXT, p_name TEXT)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
  v_type expense_type_enum;
  v_booking UUID;
BEGIN
  IF NOT public.is_restricted_user() THEN
    RETURN true;
  END IF;

  IF p_bucket IN ('revenue-attachments', 'settlement-attachments') THEN
    RETURN false;
  END IF;

  IF p_bucket NOT IN ('police-registrations', 'booking-attachments', 'expense-attachments') THEN
    RETURN true;
  END IF;

  BEGIN
    v_id := split_part(p_name, '/', 1)::uuid;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;

  IF p_bucket = 'expense-attachments' THEN
    SELECT expense_type, booking_id INTO v_type, v_booking FROM public.expenses WHERE id = v_id;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    RETURN v_type IN ('INVOICE', 'PAYMENT')
       AND v_booking IS NOT NULL
       AND NOT public.booking_id_is_locked(v_booking);
  END IF;

  RETURN EXISTS (SELECT 1 FROM public.bookings WHERE id = v_id)
     AND NOT public.booking_id_is_locked(v_id);
END;
$$;
GRANT EXECUTE ON FUNCTION public.storage_write_allowed(TEXT, TEXT) TO authenticated;

DROP POLICY IF EXISTS "Restricted users storage insert" ON storage.objects;
CREATE POLICY "Restricted users storage insert" ON storage.objects
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.storage_write_allowed(bucket_id, name));

DROP POLICY IF EXISTS "Restricted users storage update" ON storage.objects;
CREATE POLICY "Restricted users storage update" ON storage.objects
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.storage_write_allowed(bucket_id, name))
  WITH CHECK (public.storage_write_allowed(bucket_id, name));

DROP POLICY IF EXISTS "Restricted users storage delete" ON storage.objects;
CREATE POLICY "Restricted users storage delete" ON storage.objects
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.storage_write_allowed(bucket_id, name));
