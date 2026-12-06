'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import toast from 'react-hot-toast';
import StatusSquare from '@/components/StatusSquare';
import { formatDate } from '@/lib/calculations';
import { ChevronUp, ChevronDown, ChevronRight, Plus, Image as ImageIcon, Paperclip, X, Check, FileSpreadsheet, Users } from 'lucide-react';
import Switch from '@/components/Switch';
import GuestCheckinModal from '@/components/GuestCheckinModal';
import { fetchAllowedApartments } from '@/lib/apartmentAccess';
import {
  fetchCurrentUserProfile,
  isBookingLocked,
  notifyError,
  showBlockedBookingPopup,
} from '@/lib/permissions';
import { compareSortValues } from '@/lib/sort';
import { exportToExcel } from '@/lib/exportExcel';
import { getPlatformBadge } from '@/lib/platformBadge';

type TaskStatus = 'TO BE DONE' | 'DONE' | 'NA';
type InvoiceStatus = 'TO BE DONE' | 'SENT' | 'NA';

type SortColumn =
  | 'apartment'
  | 'guest_name'
  | 'platform'
  | 'check_in_date'
  | 'check_out_date'
  | 'todo_status'
  | 'guest_instructions'
  | 'police_registration'
  | 'platform_invoice'
  | 'final_liquidation';

interface BookingRow {
  id: string;
  booking_ref: string;
  guest_name: string;
  status: 'CONFIRMED' | 'PENDING CONFIRMATION' | 'CANCELLED' | 'DONE' | 'FINISHED';
  check_in_date: string;
  check_out_date: string;
  apartment_id: string;
  apartment: { name: string } | null;
  platform: { name: string } | null;
  guest_instructions: TaskStatus;
  police_registration: TaskStatus;
  police_registration_file: string | null;
  platform_invoice: InvoiceStatus;
  platform_invoice_date: string | null;
  final_liquidation: InvoiceStatus;
  final_liquidation_date: string | null;
  final_liquidation_file: string | null;
  inv_exp_done: boolean;
  // Travellers submitted through the guest self check-in link.
  guests: { count: number }[];
}

const todayISO = () => new Date().toISOString().split('T')[0];

// The ordered workflow this page walks a booking through - shown as the
// chevron strip at the top of the page. Every phase uses the same pale
// bg / dark-text-of-the-same-hue style as Pending/Confirmed's badges on
// the Bookings screen.
const WORKFLOW_PHASES: { key: string; label: string; bg: string; text: string }[] = [
  { key: 'PENDING CONFIRMATION', label: 'TO BE CONFIRMED', bg: '#FEF9C3', text: '#854D0E' },
  { key: 'CONFIRMED', label: 'CONFIRMED', bg: '#DCFCE7', text: '#166534' },
  { key: 'CHECK IN', label: 'CHECKED IN', bg: '#CCFBF1', text: '#115E59' },
  { key: 'CHECK OUT', label: 'CHECKED OUT', bg: '#E0F2FE', text: '#075985' },
  { key: 'TO INV/EXP', label: 'INPUT EXP.', bg: '#EEE9F4', text: '#582294' },
  { key: 'COMPLETED', label: 'COMPLETED', bg: '#FAE6F5', text: '#7A1763' },
];
// Keyed lookups for the grid's "To Do Status" badge and row tint - key is
// the internal status value (used for filtering/sorting), label is what's
// actually displayed.
const PHASE_STYLE: Record<string, { bg: string; text: string }> = Object.fromEntries(
  WORKFLOW_PHASES.map((p) => [p.key, { bg: p.bg, text: p.text }])
);
const PHASE_LABEL: Record<string, string> = Object.fromEntries(
  WORKFLOW_PHASES.map((p) => [p.key, p.label])
);

function hexToRgba(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// A booking's admin tasks are done once each is either completed or marked
// not applicable - nothing left in a "to be done" state. This is what moves
// a booking into TO INV/EXP; it only reaches COMPLETED once inv_exp_done is
// also set.
function isAdminTasksComplete(b: BookingRow): boolean {
  return (
    (b.guest_instructions === 'DONE' || b.guest_instructions === 'NA') &&
    (b.police_registration === 'DONE' || b.police_registration === 'NA') &&
    (b.platform_invoice === 'SENT' || b.platform_invoice === 'NA') &&
    (b.final_liquidation === 'SENT' || b.final_liquidation === 'NA')
  );
}

// Computed automatically: admin tasks done + Inv/Exp reconciled -> Completed,
// admin tasks done but Inv/Exp still pending -> To Inv/Exp, past checkout ->
// Check Out, past check-in -> Check In, otherwise the booking hasn't
// started yet so show its reservation status (Confirmed / Pending
// Confirmation / Cancelled).
function computeTodoStatus(b: BookingRow): string {
  const adminDone = isAdminTasksComplete(b);
  if (adminDone && b.inv_exp_done) return 'COMPLETED';
  if (adminDone) return 'TO INV/EXP';
  const today = todayISO();
  if (today >= b.check_out_date) return 'CHECK OUT';
  if (today >= b.check_in_date) return 'CHECK IN';
  return b.status;
}

export default function TodoPage() {
  const [userRole, setUserRole] = useState('');
  const [restricted, setRestricted] = useState(false);
  const [bookings, setBookings] = useState<BookingRow[]>([]);
  const [apartments, setApartments] = useState<any[]>([]);
  // Booking IDs with at least one Revenue entry - CA Inv/Coll & Settlement
  // can't be marked Sent without one to invoice against.
  const [revenueBookingIds, setRevenueBookingIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [showCompleted, setShowCompleted] = useState(false);
  // Snapshot of which rows were pending at the last fetch, frozen so a row
  // that becomes complete while you work on it doesn't vanish from view
  // mid-edit - it only drops off after the next refresh.
  const [pendingSnapshotIds, setPendingSnapshotIds] = useState<Set<string>>(new Set());
  const [checkinBooking, setCheckinBooking] = useState<BookingRow | null>(null);

  const [filters, setFilters] = useState({
    apartment_id: '',
    search: '',
    todo_status: '',
  });

  const [sortColumn, setSortColumn] = useState<SortColumn | null>(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');

  useEffect(() => {
    fetchBookings();
    fetchApartments();
    fetchRevenueBookingIds();
    fetchCurrentUserProfile().then((p) => {
      setUserRole(p.role);
      setRestricted(p.restricted);
    });
    // Revenue is assigned from a different screen - catch up on refocus so
    // the Sent restriction isn't left stale.
    const handleFocus = () => fetchRevenueBookingIds();
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, []);

  const fetchRevenueBookingIds = async () => {
    try {
      const { data, error } = await supabase.from('revenue_invoicing').select('booking_id');
      if (error) throw error;
      setRevenueBookingIds(new Set((data || []).map((r: any) => r.booking_id)));
    } catch (error) {
      toast.error('Failed to check Revenue records');
    }
  };

  const fetchBookings = async () => {
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from('bookings')
        .select(`
          id, booking_ref, guest_name, status, check_in_date, check_out_date,
          apartment_id, apartment:inventory_apartments(name),
          platform:inventory_platforms(name),
          guest_instructions,
          police_registration, police_registration_file,
          platform_invoice, platform_invoice_date,
          final_liquidation, final_liquidation_date, final_liquidation_file,
          inv_exp_done,
          guests:booking_guests(count)
        `)
        .neq('status', 'CANCELLED')
        .order('check_in_date', { ascending: true });

      if (error) throw error;
      const rows = (data as any) || [];
      setBookings(rows);
      setPendingSnapshotIds(
        new Set(
          rows
            .filter((b: BookingRow) => !(isAdminTasksComplete(b) && b.inv_exp_done))
            .map((b: BookingRow) => b.id)
        )
      );
    } catch (error) {
      toast.error('Failed to fetch bookings');
    } finally {
      setLoading(false);
    }
  };

  const fetchApartments = async () => {
    try {
      const data = await fetchAllowedApartments();
      setApartments(data);
    } catch (error) {
      toast.error('Failed to fetch apartments');
    }
  };

  const filteredBookings = bookings.filter((b) => {
    if (filters.apartment_id && b.apartment_id !== filters.apartment_id) return false;
    if (filters.search) {
      const q = filters.search.toLowerCase();
      const matches =
        b.guest_name?.toLowerCase().includes(q) ||
        b.booking_ref?.toLowerCase().includes(q);
      if (!matches) return false;
    }
    if (filters.todo_status && computeTodoStatus(b) !== filters.todo_status) return false;
    return true;
  });

  const visibleBookings = showCompleted
    ? filteredBookings
    : filteredBookings.filter((b) => pendingSnapshotIds.has(b.id));

  const handleExport = () => {
    exportToExcel('todo', sortedBookings, [
      { header: 'Apartment', value: (b) => b.apartment?.name },
      { header: 'Guest Name', value: (b) => b.guest_name },
      { header: 'Booking Ref', value: (b) => b.booking_ref },
      { header: 'Platform', value: (b) => b.platform?.name },
      { header: 'Booking Status', value: (b) => b.status },
      { header: 'To Do Status', value: (b) => PHASE_LABEL[computeTodoStatus(b)] || computeTodoStatus(b) },
      { header: 'Check-in Date', value: (b) => b.check_in_date },
      { header: 'Check-out Date', value: (b) => b.check_out_date },
      { header: 'Guest Instructions', value: (b) => b.guest_instructions },
      { header: 'Police Registration', value: (b) => b.police_registration },
      { header: 'Police Registration Photo', value: (b) => (b.police_registration_file ? 'Yes' : 'No') },
      { header: 'Guests Registered', value: (b) => guestCount(b) },
      { header: 'Owner Invoice', value: (b) => b.platform_invoice },
      { header: 'CA Inv/Coll & Settlement', value: (b) => b.final_liquidation },
      { header: 'CA Inv/Coll & Settlement Date', value: (b) => b.final_liquidation_date },
      { header: 'Exp Done', value: (b) => (b.inv_exp_done ? 'Yes' : 'No') },
    ]);
  };

  const handleSort = (column: SortColumn) => {
    if (sortColumn !== column) {
      setSortColumn(column);
      setSortDirection('asc');
    } else if (sortDirection === 'asc') {
      setSortDirection('desc');
    } else {
      setSortColumn(null);
    }
  };

  const getSortValue = (b: BookingRow, column: SortColumn) => {
    switch (column) {
      case 'apartment':
        return b.apartment?.name?.toLowerCase() || '';
      case 'guest_name':
        return b.guest_name?.toLowerCase() || '';
      case 'platform':
        return b.platform?.name?.toLowerCase() || '';
      case 'check_in_date':
        return b.check_in_date || '';
      case 'check_out_date':
        return b.check_out_date || '';
      case 'todo_status':
        return computeTodoStatus(b);
      case 'guest_instructions':
        return b.guest_instructions;
      case 'police_registration':
        return b.police_registration;
      case 'platform_invoice':
        return b.platform_invoice;
      case 'final_liquidation':
        return b.final_liquidation;
      default:
        return '';
    }
  };

  const sortedBookings = sortColumn
    ? [...visibleBookings].sort((a, b) => {
        const cmp = compareSortValues(getSortValue(a, sortColumn), getSortValue(b, sortColumn));
        return sortDirection === 'asc' ? cmp : -cmp;
      })
    : visibleBookings;

  const SortableHeader: React.FC<{
    column: SortColumn;
    children: React.ReactNode;
    align?: 'left' | 'center';
  }> = ({ column, children, align = 'left' }) => (
    <th
      className={`cursor-pointer select-none hover:bg-gray-200 ${align === 'center' ? '!text-center' : ''}`}
      onClick={() => handleSort(column)}
    >
      <span
        className={`inline-flex items-center gap-1 flex-wrap leading-tight ${
          align === 'center' ? 'justify-center' : ''
        }`}
      >
        {children}
        {sortColumn === column &&
          (sortDirection === 'asc' ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
      </span>
    </th>
  );

  const updateBooking = async (id: string, updates: Record<string, any>) => {
    try {
      const { error } = await supabase.from('bookings').update(updates).eq('id', id);
      if (error) throw error;
      setBookings((prev) =>
        prev.map((b) => (b.id === id ? { ...b, ...updates } : b))
      );
    } catch (error: any) {
      notifyError(error, 'Update failed');
    }
  };

  // Restricted users: Owner Invoice, CA Inv/Coll & Settlement and Expenses
  // are view-only, and nothing on a blocked booking can change. The database
  // enforces the same; this just answers before the round-trip.
  const canChange = (booking: BookingRow, adminOnlyColumn = false): boolean => {
    if (!restricted) return true;
    if (adminOnlyColumn) {
      toast.error('Only an administrator can change this column');
      return false;
    }
    if (isBookingLocked(booking)) {
      showBlockedBookingPopup();
      return false;
    }
    return true;
  };

  const handleTaskStatusChange = (
    booking: BookingRow,
    field: 'guest_instructions' | 'police_registration' | 'platform_invoice' | 'final_liquidation',
    dateField: 'platform_invoice_date' | 'final_liquidation_date' | null,
    value: string
  ) => {
    if (!canChange(booking, field === 'platform_invoice' || field === 'final_liquidation')) return;
    if (field === 'final_liquidation' && value === 'SENT' && !revenueBookingIds.has(booking.id)) {
      toast.error('Assign Revenue to this booking before marking CA Inv/Coll & Settlement as Sent');
      // Sent is unreachable without Revenue, so skip past it (NA -> Sent
      // would otherwise land back on NA every click, with no way through
      // to complete the cycle) straight to To Be Done instead of no-op'ing.
      updateBooking(booking.id, { final_liquidation: 'TO BE DONE' });
      return;
    }
    const updates: Record<string, any> = { [field]: value };
    const isCompleteValue = value === 'DONE' || value === 'SENT';
    if (dateField) {
      if (isCompleteValue && !booking[dateField]) {
        updates[dateField] = todayISO();
      }
      if (value === 'NA') {
        updates[dateField] = null;
      }
    }
    // Final liquidation sent closes the booking out - but only to FINISHED
    // once the guest has actually left (today past check-out). If they're
    // still on the property, the admin paperwork is done but the stay isn't
    // over yet, so use DONE instead. Un-sending it re-opens the booking
    // rather than leaving it stuck as Done/Finished.
    if (field === 'final_liquidation' && booking.status !== 'CANCELLED') {
      if (value === 'SENT') {
        updates.status = todayISO() > booking.check_out_date ? 'FINISHED' : 'DONE';
      } else if (booking.status === 'FINISHED' || booking.status === 'DONE') {
        updates.status = 'CONFIRMED';
      }
    }
    updateBooking(booking.id, updates);
  };

  const handleInvExpToggle = (booking: BookingRow) => {
    if (!canChange(booking, true)) return;
    updateBooking(booking.id, { inv_exp_done: !booking.inv_exp_done });
  };

  const handleDateChange = (
    id: string,
    dateField: 'platform_invoice_date' | 'final_liquidation_date',
    value: string
  ) => {
    updateBooking(id, { [dateField]: value || null });
  };

  const handlePoliceFileChange = async (booking: BookingRow, file?: File) => {
    if (!file) return;
    if (!canChange(booking)) return;
    const toastId = toast.loading('Uploading photo...');
    try {
      // Phone camera captures can come without a usable extension in the name.
      const nameExt = file.name.includes('.') ? file.name.split('.').pop() : '';
      const ext = nameExt || file.type.split('/')[1] || 'jpg';
      const path = `${booking.id}/${Date.now()}.${ext}`;
      const { error: uploadError } = await supabase.storage
        .from('police-registrations')
        .upload(path, file, { upsert: true, contentType: file.type || undefined });
      if (uploadError) throw uploadError;
      await updateBooking(booking.id, { police_registration_file: path });
      toast.success('Photo attached', { id: toastId });
    } catch (error: any) {
      toast.error(error.message || 'Failed to upload photo', { id: toastId });
    }
  };

  const handleViewPoliceFile = async (path: string) => {
    try {
      const { data, error } = await supabase.storage
        .from('police-registrations')
        .createSignedUrl(path, 60);
      if (error) throw error;
      if (data?.signedUrl) window.open(data.signedUrl, '_blank');
    } catch (error: any) {
      toast.error(error.message || 'Failed to open photo');
    }
  };

  const handleDeletePoliceFile = async (booking: BookingRow) => {
    if (!booking.police_registration_file) return;
    if (!canChange(booking)) return;
    if (!confirm('Remove this photo?')) return;
    try {
      await supabase.storage
        .from('police-registrations')
        .remove([booking.police_registration_file]);
      await updateBooking(booking.id, { police_registration_file: null });
      toast.success('Photo removed');
    } catch (error: any) {
      toast.error(error.message || 'Failed to remove photo');
    }
  };

  const guestCount = (b: BookingRow) => b.guests?.[0]?.count || 0;

  // Opens the guest check-in panel (share link + submitted travellers).
  const renderCheckinButton = (b: BookingRow) => {
    const count = guestCount(b);
    return (
      <button
        type="button"
        onClick={() => setCheckinBooking(b)}
        title={count ? `${count} guest(s) registered — view / share link` : 'Guest check-in link'}
        className="relative p-1 hover:bg-gray-200 rounded"
      >
        <Users size={14} className={count ? 'text-green-600' : 'text-gray-500'} />
        {count > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-green-600 text-white text-[9px] font-bold leading-[14px] text-center">
            {count}
          </span>
        )}
      </button>
    );
  };

  const handleViewLiquidationFile = async (path: string) => {
    try {
      const { data, error } = await supabase.storage
        .from('settlement-attachments')
        .createSignedUrl(path, 60);
      if (error) throw error;
      if (data?.signedUrl) window.open(data.signedUrl, '_blank');
    } catch (error: any) {
      toast.error(error.message || 'Failed to open settlement PDF');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">To Do</h1>
          <p className="text-gray-600 mt-1">
            Track booking status and pending administrative tasks
          </p>
        </div>
        {userRole === 'admin' && (
          <button onClick={handleExport} className="btn-secondary flex items-center gap-2">
            <FileSpreadsheet size={18} />
            Export
          </button>
        )}
      </div>

      {/* Workflow legend */}
      <div className="card">
        {/* Desktop: interlocking chevron strip */}
        <div className="hidden md:flex">
          {WORKFLOW_PHASES.map((phase, idx) => {
            const isFirst = idx === 0;
            const isLast = idx === WORKFLOW_PHASES.length - 1;
            return (
              <div
                key={phase.key}
                className="flex-1 flex items-center justify-center text-xs font-bold uppercase tracking-wide py-3 text-center px-3"
                style={{
                  backgroundColor: phase.bg,
                  color: phase.text,
                  marginLeft: isFirst ? 0 : -18,
                  clipPath: isFirst
                    ? 'polygon(0 0, calc(100% - 18px) 0, 100% 50%, calc(100% - 18px) 100%, 0 100%)'
                    : isLast
                    ? 'polygon(18px 50%, 0 0, 100% 0, 100% 100%, 0 100%)'
                    : 'polygon(18px 50%, 0 0, calc(100% - 18px) 0, 100% 50%, calc(100% - 18px) 100%, 0 100%)',
                }}
              >
                {phase.label}
              </div>
            );
          })}
        </div>

        {/* Mobile: wrapping pill strip - the chevron shapes above can't wrap,
            so this trades the arrow interlock for numbered badges that wrap
            onto as many rows as the screen needs. */}
        <div className="md:hidden flex flex-wrap items-center gap-x-1.5 gap-y-2">
          {WORKFLOW_PHASES.map((phase, idx) => (
            <React.Fragment key={phase.key}>
              <span
                className="inline-flex items-center gap-1.5 rounded-full py-1.5 pl-1.5 pr-3 text-[11px] font-bold uppercase tracking-wide"
                style={{ backgroundColor: phase.bg, color: phase.text }}
              >
                <span
                  className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-white/60 text-[10px]"
                >
                  {idx + 1}
                </span>
                {phase.label}
              </span>
              {idx < WORKFLOW_PHASES.length - 1 && (
                <ChevronRight size={14} className="text-gray-300 shrink-0" />
              )}
            </React.Fragment>
          ))}
        </div>
      </div>

      {/* Filter line */}
      <div className="card">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-7 gap-3">
          <select
            value={filters.apartment_id}
            onChange={(e) => setFilters({ ...filters, apartment_id: e.target.value })}
            className="select"
          >
            <option value="">All Apartments</option>
            {apartments.filter((apt) => apt.active !== false).map((apt) => (
              <option key={apt.id} value={apt.id}>
                {apt.name}
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder="Search guest or reference..."
            value={filters.search}
            onChange={(e) => setFilters({ ...filters, search: e.target.value })}
            className="input"
          />
          <select
            value={filters.todo_status}
            onChange={(e) => setFilters({ ...filters, todo_status: e.target.value })}
            className="select"
          >
            <option value="">All To Do Status</option>
            <option value="PENDING CONFIRMATION">To Be Confirmed</option>
            <option value="CONFIRMED">Confirmed</option>
            <option value="CHECK IN">Checked In</option>
            <option value="CHECK OUT">Checked Out</option>
            <option value="TO INV/EXP">Input Exp.</option>
            <option value="COMPLETED">Completed</option>
          </select>
          <Switch
            checked={showCompleted}
            onChange={setShowCompleted}
            className="col-span-full flex items-center gap-2.5 text-sm text-gray-800"
          >
            Show also COMPLETED bookings
          </Switch>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-12">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
        </div>
      ) : (
        <div className="card">
        <div className="hidden md:block overflow-x-auto">
          <table className="table [table-layout:fixed] w-full text-xs [&_th]:text-xs [&_th]:px-2 [&_th]:py-1.5 [&_td]:text-xs [&_td]:px-2 [&_td]:py-1.5">
            <colgroup>
              <col className="w-[90px]" />
              <col className="w-[195px]" />
              <col className="w-[50px]" />
              <col className="w-[75px]" />
              <col className="w-[80px]" />
              <col className="w-[165px]" />
              <col className="w-[70px]" />
              <col className="w-[95px]" />
              <col className="w-[70px]" />
              <col className="w-[70px]" />
              <col className="w-[70px]" />
            </colgroup>
            <thead>
              <tr>
                <SortableHeader column="apartment">Apartment</SortableHeader>
                <SortableHeader column="guest_name">Booking</SortableHeader>
                <SortableHeader column="platform" align="center">Platform</SortableHeader>
                <SortableHeader column="check_in_date">Check-in</SortableHeader>
                <SortableHeader column="check_out_date">Check-out</SortableHeader>
                <SortableHeader column="todo_status">To Do Status</SortableHeader>
                <SortableHeader column="guest_instructions" align="center">Guest Instructions</SortableHeader>
                <SortableHeader column="police_registration" align="center">Police Registration</SortableHeader>
                <SortableHeader column="platform_invoice" align="center">Owner Invoice</SortableHeader>
                <SortableHeader column="final_liquidation" align="center">CA Inv/Coll & Settlement</SortableHeader>
                <th className="!text-center">Expenses</th>
              </tr>
            </thead>
            <tbody>
              {sortedBookings.length === 0 ? (
                <tr>
                  <td colSpan={11} className="text-center py-8 text-gray-500">
                    {showCompleted
                      ? 'No bookings found'
                      : 'No pending tasks — everything is up to date'}
                  </td>
                </tr>
              ) : (
                sortedBookings.map((b) => {
                  const todoStatus = computeTodoStatus(b);
                  const phaseStyle = PHASE_STYLE[todoStatus];
                  return (
                    <tr
                      key={b.id}
                      style={phaseStyle ? { backgroundColor: hexToRgba(phaseStyle.bg, 0.35) } : undefined}
                    >
                      <td>{b.apartment?.name}</td>
                      <td>
                        <div>{b.guest_name}</div>
                        <div className="text-gray-400">{b.booking_ref}</div>
                      </td>
                      <td className="text-center">
                        {(() => {
                          const badge = getPlatformBadge(b.platform?.name);
                          return (
                            <span
                              title={b.platform?.name || 'No platform'}
                              className={`inline-flex items-center justify-center w-8 h-8 rounded-full text-xs font-bold ${
                                badge.textClassName || 'text-white'
                              } ${badge.className}`}
                            >
                              {badge.text}
                            </span>
                          );
                        })()}
                      </td>
                      <td className="whitespace-nowrap">{formatDate(b.check_in_date)}</td>
                      <td className="whitespace-nowrap">{formatDate(b.check_out_date)}</td>
                      <td>
                        <span
                          className="px-2.5 py-1 rounded-full text-sm font-medium whitespace-nowrap"
                          style={
                            phaseStyle
                              ? { backgroundColor: phaseStyle.bg, color: phaseStyle.text }
                              : undefined
                          }
                        >
                          {PHASE_LABEL[todoStatus] || todoStatus}
                        </span>
                      </td>
                      <td className="text-center">
                        <StatusSquare
                          value={b.guest_instructions}
                          doneValue="DONE"
                          onChange={(value) =>
                            handleTaskStatusChange(b, 'guest_instructions', null, value)
                          }
                        />
                      </td>
                      <td>
                        <div className="flex flex-nowrap gap-1 items-center justify-center">
                          {renderCheckinButton(b)}
                          {b.police_registration_file ? (
                            <div className="flex flex-col items-center">
                              <button
                                type="button"
                                onClick={() => handleViewPoliceFile(b.police_registration_file!)}
                                title="View attached photo"
                                className="p-0.5 hover:bg-gray-200 rounded"
                              >
                                <ImageIcon size={14} className="text-gray-600" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeletePoliceFile(b)}
                                title="Remove photo"
                                className="p-0.5 hover:bg-red-100 rounded"
                              >
                                <X size={14} className="text-red-500" />
                              </button>
                            </div>
                          ) : (
                            <label
                              title="Attach photo"
                              className="p-1 hover:bg-gray-200 rounded cursor-pointer"
                            >
                              <Plus size={14} className="text-gray-500" />
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                onChange={(e) => {
                                  handlePoliceFileChange(b, e.target.files?.[0] || undefined);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          )}
                          <StatusSquare
                            value={b.police_registration}
                            doneValue="DONE"
                            onChange={(value) =>
                              handleTaskStatusChange(b, 'police_registration', null, value)
                            }
                          />
                        </div>
                      </td>
                      <td className="text-center">
                        <StatusSquare
                          value={b.platform_invoice}
                          doneValue="SENT"
                          disabled={restricted}
                          onChange={(value) =>
                            handleTaskStatusChange(
                              b,
                              'platform_invoice',
                              'platform_invoice_date',
                              value
                            )
                          }
                        />
                      </td>
                      <td
                        className="text-center"
                        title={
                          !revenueBookingIds.has(b.id)
                            ? 'No Revenue assigned to this booking yet'
                            : undefined
                        }
                      >
                        <div className="flex flex-wrap gap-1.5 items-center justify-center">
                          {b.final_liquidation_file ? (
                            <button
                              type="button"
                              onClick={() => handleViewLiquidationFile(b.final_liquidation_file!)}
                              title="View settlement PDF"
                              className="p-1 hover:bg-gray-200 rounded"
                            >
                              <Paperclip size={14} className="text-gray-600" />
                            </button>
                          ) : (
                            userRole === 'admin' && (
                              <Link
                                href={`/protected/settlements?booking=${b.id}`}
                                title="Generate settlement"
                                className="p-1 hover:bg-gray-200 rounded"
                              >
                                <Plus size={14} className="text-gray-500" />
                              </Link>
                            )
                          )}
                          <StatusSquare
                            value={b.final_liquidation}
                            doneValue="SENT"
                            disabled={restricted}
                            onChange={(value) =>
                              handleTaskStatusChange(
                                b,
                                'final_liquidation',
                                'final_liquidation_date',
                                value
                              )
                            }
                          />
                        </div>
                      </td>
                      <td className="text-center">
                        <button
                          type="button"
                          onClick={() => handleInvExpToggle(b)}
                          disabled={restricted}
                          title={`Expenses ${b.inv_exp_done ? 'done' : 'pending'} — ${restricted ? 'view only' : 'click to change'}`}
                          className="inline-flex items-center justify-center disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <span
                            className={`w-6 h-6 rounded border-2 flex items-center justify-center transition ${
                              b.inv_exp_done
                                ? 'bg-green-500 border-green-500'
                                : 'bg-white border-gray-300 hover:border-gray-400'
                            }`}
                          >
                            {b.inv_exp_done && (
                              <Check size={16} className="text-white" strokeWidth={3} />
                            )}
                          </span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile cards */}
        <div className="md:hidden space-y-3">
          {sortedBookings.length === 0 ? (
            <p className="text-center py-8 text-gray-500">
              {showCompleted
                ? 'No bookings found'
                : 'No pending tasks — everything is up to date'}
            </p>
          ) : (
            sortedBookings.map((b) => {
              const todoStatus = computeTodoStatus(b);
              const phaseStyle = PHASE_STYLE[todoStatus];
              const platformBadge = getPlatformBadge(b.platform?.name);
              return (
                <div
                  key={b.id}
                  className="border border-gray-200 rounded-2xl p-3"
                  style={phaseStyle ? { backgroundColor: hexToRgba(phaseStyle.bg, 0.35) } : undefined}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        title={b.platform?.name || 'No platform'}
                        className={`shrink-0 inline-flex items-center justify-center w-8 h-8 rounded-full text-xs font-bold ${
                          platformBadge.textClassName || 'text-white'
                        } ${platformBadge.className}`}
                      >
                        {platformBadge.text}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs text-gray-500">{b.apartment?.name}</div>
                        <div className="font-medium">{b.guest_name}</div>
                        <div className="text-gray-400 text-xs truncate">{b.booking_ref}</div>
                      </div>
                    </div>
                    <span
                      className="shrink-0 px-2.5 py-1 rounded-full text-xs font-medium whitespace-nowrap"
                      style={
                        phaseStyle
                          ? { backgroundColor: phaseStyle.bg, color: phaseStyle.text }
                          : undefined
                      }
                    >
                      {PHASE_LABEL[todoStatus] || todoStatus}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm mt-3 pt-3 border-t border-black/10">
                    <div>
                      <div className="text-xs text-gray-500">Check-in</div>
                      <div className="font-medium">{formatDate(b.check_in_date)}</div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-500">Check-out</div>
                      <div className="font-medium">{formatDate(b.check_out_date)}</div>
                    </div>
                  </div>

                  <div className="mt-3 pt-3 border-t border-black/10 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-sm">Guest Instructions</span>
                      <StatusSquare
                        value={b.guest_instructions}
                        doneValue="DONE"
                        onChange={(value) =>
                          handleTaskStatusChange(b, 'guest_instructions', null, value)
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-sm">Police Registration</span>
                      <div className="flex items-center gap-1.5">
                        {renderCheckinButton(b)}
                        {b.police_registration_file ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleViewPoliceFile(b.police_registration_file!)}
                              title="View attached photo"
                              className="p-1 hover:bg-gray-200 rounded"
                            >
                              <ImageIcon size={14} className="text-gray-600" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeletePoliceFile(b)}
                              title="Remove photo"
                              className="p-1 hover:bg-red-100 rounded"
                            >
                              <X size={14} className="text-red-500" />
                            </button>
                          </>
                        ) : (
                          <label
                            title="Attach photo"
                            className="p-1 hover:bg-gray-200 rounded cursor-pointer"
                          >
                            <Plus size={14} className="text-gray-500" />
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              onChange={(e) => {
                                handlePoliceFileChange(b, e.target.files?.[0] || undefined);
                                e.target.value = '';
                              }}
                            />
                          </label>
                        )}
                        <StatusSquare
                          value={b.police_registration}
                          doneValue="DONE"
                          onChange={(value) =>
                            handleTaskStatusChange(b, 'police_registration', null, value)
                          }
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-sm">Owner Invoice</span>
                      <StatusSquare
                        value={b.platform_invoice}
                        doneValue="SENT"
                        disabled={restricted}
                        onChange={(value) =>
                          handleTaskStatusChange(b, 'platform_invoice', 'platform_invoice_date', value)
                        }
                      />
                    </div>
                    <div
                      className="flex items-center justify-between"
                      title={
                        !revenueBookingIds.has(b.id)
                          ? 'No Revenue assigned to this booking yet'
                          : undefined
                      }
                    >
                      <span className="text-sm">CA Inv/Coll & Settlement</span>
                      <div className="flex items-center gap-1.5">
                        {b.final_liquidation_file ? (
                          <button
                            type="button"
                            onClick={() => handleViewLiquidationFile(b.final_liquidation_file!)}
                            title="View settlement PDF"
                            className="p-1 hover:bg-gray-200 rounded"
                          >
                            <Paperclip size={14} className="text-gray-600" />
                          </button>
                        ) : (
                          userRole === 'admin' && (
                            <Link
                              href={`/protected/settlements?booking=${b.id}`}
                              title="Generate settlement"
                              className="p-1 hover:bg-gray-200 rounded"
                            >
                              <Plus size={14} className="text-gray-500" />
                            </Link>
                          )
                        )}
                        <StatusSquare
                          value={b.final_liquidation}
                          doneValue="SENT"
                          disabled={restricted}
                          onChange={(value) =>
                            handleTaskStatusChange(b, 'final_liquidation', 'final_liquidation_date', value)
                          }
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-sm">Expenses</span>
                      <button
                        type="button"
                        onClick={() => handleInvExpToggle(b)}
                        disabled={restricted}
                        title={`Expenses ${b.inv_exp_done ? 'done' : 'pending'} — ${restricted ? 'view only' : 'click to change'}`}
                        className="inline-flex items-center justify-center disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <span
                          className={`w-6 h-6 rounded border-2 flex items-center justify-center transition ${
                            b.inv_exp_done
                              ? 'bg-green-500 border-green-500'
                              : 'bg-white border-gray-300 hover:border-gray-400'
                          }`}
                        >
                          {b.inv_exp_done && (
                            <Check size={16} className="text-white" strokeWidth={3} />
                          )}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
        </div>
      )}

      {checkinBooking && (
        <GuestCheckinModal
          bookingId={checkinBooking.id}
          guestName={checkinBooking.guest_name}
          readOnly={restricted && isBookingLocked(checkinBooking)}
          onClose={() => setCheckinBooking(null)}
          onGuestsChange={(count) =>
            setBookings((prev) =>
              prev.map((b) => (b.id === checkinBooking.id ? { ...b, guests: [{ count }] } : b))
            )
          }
        />
      )}
    </div>
  );
}
