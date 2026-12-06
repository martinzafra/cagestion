import toast from 'react-hot-toast';
import { supabase } from '@/lib/supabase';

// "Restricted" users (users.restricted = true, e.g. Karo) get tighter write
// permissions. The database enforces every rule (see the
// 20261206000000_restricted_users_and_expense_audit migration); these
// helpers only mirror them in the UI so buttons are hidden/disabled and the
// user gets a clear popup instead of a raw error.

export const BLOCKED_BOOKING_MESSAGE =
  'Blocked booking since it has more than 15 days from the checkout. Contact the administrator to make any modification on these records.';

export const RESTRICTED_EXPENSE_TYPES = ['INVOICE', 'PAYMENT'];

const LOCKED_STATUSES = ['FINISHED', 'DONE', 'CANCELLED'];
const LOCK_AFTER_DAYS = 15;

export interface UserProfile {
  role: string;
  restricted: boolean;
}

export async function fetchCurrentUserProfile(): Promise<UserProfile> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return { role: '', restricted: false };

  const { data } = await supabase
    .from('users')
    .select('role, restricted')
    .eq('id', session.user.id)
    .single();

  return { role: data?.role || '', restricted: !!data?.restricted };
}

// Same calendar the database uses (Europe/Madrid), as YYYY-MM-DD.
function lockCutoffISO(): string {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Madrid' });
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - LOCK_AFTER_DAYS);
  return d.toISOString().split('T')[0];
}

// FINISHED/DONE/CANCELLED and check-out more than 15 days ago.
export function isBookingLocked(
  booking?: { status?: string | null; check_out_date?: string | null } | null
): boolean {
  if (!booking?.status || !booking.check_out_date) return false;
  return LOCKED_STATUSES.includes(booking.status) && booking.check_out_date < lockCutoffISO();
}

const BLOCKED_EVENT = 'blocked-booking-popup';

export function showBlockedBookingPopup() {
  window.dispatchEvent(new Event(BLOCKED_EVENT));
}

export function onBlockedBookingPopup(handler: () => void): () => void {
  window.addEventListener(BLOCKED_EVENT, handler);
  return () => window.removeEventListener(BLOCKED_EVENT, handler);
}

// Shows the blocked-booking popup for the database's lock error, a toast for
// anything else.
export function notifyError(error: any, fallback = 'An error occurred') {
  const message: string = error?.message || fallback;
  if (message.startsWith('Blocked booking')) showBlockedBookingPopup();
  else toast.error(message);
}
