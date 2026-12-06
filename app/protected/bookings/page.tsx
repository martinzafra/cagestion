'use client';

import React, { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Plus, Calendar, List, FileSpreadsheet } from 'lucide-react';
import BookingForm from '@/components/BookingForm';
import BookingsList from '@/components/BookingsList';
import BookingCalendar from '@/components/BookingCalendar';
import ApartmentChipFilter from '@/components/ApartmentChipFilter';
import Switch from '@/components/Switch';
import { getApartmentColorMap } from '@/lib/apartmentColors';
import { fetchAllowedApartments, fetchAllApartments } from '@/lib/apartmentAccess';
import { fetchCurrentUserProfile, isBookingLocked, showBlockedBookingPopup } from '@/lib/permissions';
import { exportToExcel } from '@/lib/exportExcel';
import toast from 'react-hot-toast';

type ViewMode = 'list' | 'calendar';

export default function BookingsPage() {
  const [userRole, setUserRole] = useState('');
  const [restricted, setRestricted] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [showForm, setShowForm] = useState(false);
  const [editingBookingId, setEditingBookingId] = useState<string | undefined>(undefined);
  const [bookings, setBookings] = useState<any[]>([]);
  const [calendarBookings, setCalendarBookings] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [apartments, setApartments] = useState<any[]>([]);
  const [allApartments, setAllApartments] = useState<any[]>([]);
  const [calendarApartmentIds, setCalendarApartmentIds] = useState<string[]>([]);
  const [showFinished, setShowFinished] = useState(false);

  const [listFilters, setListFilters] = useState({
    apartment_id: '',
    status: '',
    search: '',
    dateFrom: '',
    dateTo: '',
  });

  useEffect(() => {
    fetchBookings();
    fetchCalendarBookings();
    fetchApartments();
    fetchCurrentUserProfile().then((p) => {
      setUserRole(p.role);
      setRestricted(p.restricted);
    });
  }, []);

  const fetchBookings = async () => {
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from('bookings')
        .select(`
          *,
          agent:inventory_agents(name),
          apartment:inventory_apartments(name),
          platform:inventory_platforms(name),
          payment_type:inventory_payment_types(name)
        `)
        .order('check_in_date', { ascending: false });

      if (error) throw error;
      setBookings(data || []);
    } catch (error) {
      toast.error('Failed to fetch bookings');
    } finally {
      setLoading(false);
    }
  };

  // Calendar-only read path: bypasses the per-agent apartment scoping (via
  // get_calendar_bookings(), a SECURITY DEFINER function) so every user sees
  // every apartment's bookings in the calendar, while the list view above
  // keeps the normal restricted query.
  const fetchCalendarBookings = async () => {
    try {
      const { data, error } = await supabase.rpc('get_calendar_bookings');
      if (error) throw error;
      setCalendarBookings(
        (data || []).map((row: any) => ({
          ...row,
          apartment: { name: row.apartment_name },
        }))
      );
    } catch (error) {
      toast.error('Failed to fetch calendar bookings');
    }
  };

  const fetchApartments = async () => {
    try {
      const [allowed, all] = await Promise.all([fetchAllowedApartments(), fetchAllApartments()]);
      setApartments(allowed);
      setAllApartments(all);
      // Calendar starts scoped to the apartments this user manages, but every
      // apartment is still selectable — checking additional chips shows the
      // full calendar.
      setCalendarApartmentIds((prev) =>
        prev.length === 0
          ? allowed.filter((a) => a.active !== false).map((a) => a.id)
          : prev
      );
    } catch (error) {
      toast.error('Failed to fetch apartments');
    }
  };

  const handleNewBooking = () => {
    setEditingBookingId(undefined);
    setShowForm((prev) => !prev);
  };

  const editingLocked =
    restricted && !!editingBookingId && isBookingLocked(bookings.find((b) => b.id === editingBookingId));

  const handleEditBooking = (id: string) => {
    // Restricted users can still open a blocked booking to look at it, but
    // read-only, and they're told why.
    if (restricted && isBookingLocked(bookings.find((b) => b.id === id))) {
      showBlockedBookingPopup();
    }
    setEditingBookingId(id);
    setShowForm(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleFormSuccess = () => {
    setShowForm(false);
    setEditingBookingId(undefined);
    fetchBookings();
    fetchCalendarBookings();
    toast.success(editingBookingId ? 'Booking updated successfully' : 'Booking created successfully');
  };

  const handleFormCancel = () => {
    setShowForm(false);
    setEditingBookingId(undefined);
  };

  const filteredBookings = bookings.filter((b) => {
    if (!showFinished && (b.status === 'FINISHED' || b.status === 'CANCELLED')) return false;
    if (listFilters.apartment_id && b.apartment_id !== listFilters.apartment_id)
      return false;
    if (listFilters.status && b.status !== listFilters.status) return false;
    if (listFilters.dateFrom && b.check_in_date < listFilters.dateFrom) return false;
    if (listFilters.dateTo && b.check_in_date > listFilters.dateTo) return false;
    if (listFilters.search) {
      const q = listFilters.search.toLowerCase();
      const matches =
        b.guest_name?.toLowerCase().includes(q) ||
        b.booking_ref?.toLowerCase().includes(q);
      if (!matches) return false;
    }
    return true;
  });

  const handleExport = () => {
    exportToExcel('bookings', filteredBookings, [
      { header: 'Booking Date', value: (b) => b.booking_date },
      { header: 'Booking Ref', value: (b) => b.booking_ref },
      { header: 'Status', value: (b) => b.status },
      { header: 'Agent', value: (b) => b.agent?.name },
      { header: 'Apartment', value: (b) => b.apartment?.name },
      { header: 'Platform', value: (b) => b.platform?.name },
      { header: 'Guest Name', value: (b) => b.guest_name },
      { header: 'Guest Phone', value: (b) => b.guest_phone },
      { header: 'Guest Email', value: (b) => b.guest_email },
      { header: 'Check-in Date', value: (b) => b.check_in_date },
      { header: 'Check-in Time', value: (b) => b.check_in_time },
      { header: 'Check-out Date', value: (b) => b.check_out_date },
      { header: 'Check-out Time', value: (b) => b.check_out_time },
      { header: 'Nights', value: (b) => b.nights },
      { header: 'Number of Guests', value: (b) => b.number_of_guests },
      { header: 'Deposit', value: (b) => b.deposit },
      { header: 'Deposit Amount', value: (b) => b.deposit_amount },
      { header: 'Payment Type', value: (b) => b.payment_type?.name },
      { header: 'Price Basis', value: (b) => b.price_basis },
      { header: 'Daily Price', value: (b) => b.daily_price },
      { header: 'Total Rent', value: (b) => b.total_rent },
      { header: 'Cleaning Charge', value: (b) => b.cleaning_charge },
      { header: 'Other Charge', value: (b) => b.other_charge },
      { header: 'Guest Total Amount', value: (b) => b.guest_total_amount },
      { header: 'Owners Booking', value: (b) => (b.owners_booking ? 'Yes' : 'No') },
      { header: 'Comments', value: (b) => b.comments },
      { header: 'Guest Comments', value: (b) => b.guest_comments },
      { header: 'Police Registration', value: (b) => b.police_registration },
      { header: 'Owner Invoice', value: (b) => b.platform_invoice },
      { header: 'Owner Invoice Date', value: (b) => b.platform_invoice_date },
      { header: 'Final Liquidation', value: (b) => b.final_liquidation },
      { header: 'Final Liquidation Date', value: (b) => b.final_liquidation_date },
      { header: 'Inv & Exp Done', value: (b) => (b.inv_exp_done ? 'Yes' : 'No') },
    ]);
  };

  const colorMap = getApartmentColorMap(apartments);
  const activeApartments = apartments.filter((a) => a.active !== false);
  const calendarColorMap = getApartmentColorMap(allApartments);
  const activeAllApartments = allApartments.filter((a) => a.active !== false);

  const toggleCalendarApartment = (id: string) => {
    setCalendarApartmentIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Bookings</h1>
          <p className="text-gray-600 mt-1">Manage accommodation reservations</p>
        </div>
        <div className="flex items-center gap-2">
          {userRole === 'admin' && (
            <button onClick={handleExport} className="btn-secondary flex items-center gap-2">
              <FileSpreadsheet size={18} />
              Export
            </button>
          )}
          <button onClick={handleNewBooking} className="btn-primary flex items-center gap-2">
            <Plus size={18} />
            New Booking
          </button>
        </div>
      </div>

      {showForm && (
        <div className="card">
          <BookingForm
            bookingId={editingBookingId}
            onSuccess={handleFormSuccess}
            onCancel={handleFormCancel}
            readOnly={editingLocked}
          />
        </div>
      )}

      {/* View Mode Selector */}
      <div className="flex gap-2 border-b">
        <button
          onClick={() => setViewMode('list')}
          className={`flex items-center gap-2 px-4 py-2 font-medium transition ${
            viewMode === 'list'
              ? 'border-b-2 border-blue-600 text-blue-600'
              : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          <List size={18} />
          List View
        </button>
        <button
          onClick={() => setViewMode('calendar')}
          className={`flex items-center gap-2 px-4 py-2 font-medium transition ${
            viewMode === 'calendar'
              ? 'border-b-2 border-blue-600 text-blue-600'
              : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          <Calendar size={18} />
          Calendar View
        </button>
      </div>

      {loading ? (
        <div className="flex justify-center py-12">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
        </div>
      ) : viewMode === 'list' ? (
        <>
          {/* Filter line */}
          <div className="card">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 items-start">
              <select
                value={listFilters.apartment_id}
                onChange={(e) =>
                  setListFilters({ ...listFilters, apartment_id: e.target.value })
                }
                className="select"
              >
                <option value="">All Apartments</option>
                {activeApartments.map((apt) => (
                  <option key={apt.id} value={apt.id}>
                    {apt.name}
                  </option>
                ))}
              </select>
              <select
                value={listFilters.status}
                onChange={(e) =>
                  setListFilters({ ...listFilters, status: e.target.value })
                }
                className="select"
              >
                <option value="">All Statuses</option>
                <option value="CONFIRMED">Confirmed</option>
                <option value="PENDING CONFIRMATION">Pending Confirmation</option>
                <option value="DONE">Done</option>
                <option value="FINISHED">Finished</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
              <div>
                <input
                  type="date"
                  title="Check-in from"
                  value={listFilters.dateFrom}
                  onChange={(e) =>
                    setListFilters({ ...listFilters, dateFrom: e.target.value })
                  }
                  className="input"
                />
              </div>
              <div>
                <input
                  type="date"
                  title="Check-in to"
                  value={listFilters.dateTo}
                  onChange={(e) =>
                    setListFilters({ ...listFilters, dateTo: e.target.value })
                  }
                  className="input"
                />
              </div>
              <input
                type="text"
                placeholder="Search guest or reference..."
                value={listFilters.search}
                onChange={(e) =>
                  setListFilters({ ...listFilters, search: e.target.value })
                }
                className="input"
              />
              <Switch
                checked={showFinished}
                onChange={setShowFinished}
                className="col-span-full flex items-center gap-2.5 text-sm text-gray-800 whitespace-nowrap"
              >
                Show also FINISHED bookings
              </Switch>
            </div>
          </div>
          <BookingsList
            bookings={filteredBookings}
            onRefresh={() => {
              fetchBookings();
              fetchCalendarBookings();
            }}
            onEdit={handleEditBooking}
            canDelete={!restricted}
          />
        </>
      ) : (
        <div className="card">
          <div className="mb-4">
            <label className="label">Filter by Apartment</label>
            <ApartmentChipFilter
              apartments={activeAllApartments}
              selectedIds={calendarApartmentIds}
              onToggle={toggleCalendarApartment}
              colorMap={calendarColorMap}
            />
          </div>
          <BookingCalendar
            bookings={calendarBookings}
            apartments={allApartments}
            selectedApartmentIds={calendarApartmentIds}
          />
        </div>
      )}
    </div>
  );
}
