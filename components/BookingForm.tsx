'use client';

import React, { useState, useEffect, useRef } from 'react';
import { supabase } from '@/lib/supabase';
import { calculateNights, round2 } from '@/lib/calculations';
import toast from 'react-hot-toast';
import Switch from './Switch';
import { Lock, Paperclip, Plus, X } from 'lucide-react';
import { notifyError } from '@/lib/permissions';

interface BookingFormProps {
  bookingId?: string;
  onSuccess: () => void;
  onCancel: () => void;
  // Blocked booking opened by a restricted user: everything is shown but
  // nothing can be changed.
  readOnly?: boolean;
}

// Native <input type="number"> can't render thousands separators, so money
// fields use this text input instead: formatted ("1,234.56") while not
// focused, raw digits while typing so the formatter doesn't fight the cursor.
interface FormattedNumberInputProps {
  name: string;
  value: number | null;
  onValueChange: (value: number) => void;
  disabled?: boolean;
  required?: boolean;
  className?: string;
}

const FormattedNumberInput: React.FC<FormattedNumberInputProps> = ({
  name,
  value,
  onValueChange,
  disabled,
  required,
  className,
}) => {
  const [focused, setFocused] = useState(false);
  const [rawText, setRawText] = useState('');

  const formatted =
    value === null || value === undefined
      ? ''
      : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <input
      type="text"
      inputMode="decimal"
      name={name}
      value={focused ? rawText : formatted}
      onChange={(e) => {
        const next = e.target.value;
        setRawText(next);
        const parsed = parseFloat(next.replace(/,/g, ''));
        onValueChange(Number.isNaN(parsed) ? 0 : parsed);
      }}
      onFocus={(e) => {
        setRawText(value === null || value === undefined ? '' : String(value));
        setFocused(true);
        e.target.select();
      }}
      onBlur={() => setFocused(false)}
      disabled={disabled}
      required={required}
      className={className}
    />
  );
};

interface FormData {
  booking_date: string;
  booking_ref: string;
  agent_id: string;
  apartment_id: string;
  platform_id: string;
  status: 'CONFIRMED' | 'PENDING CONFIRMATION' | 'CANCELLED' | 'DONE' | 'FINISHED';
  guest_name: string;
  guest_phone: string;
  guest_email: string;
  check_in_date: string;
  check_in_time: string;
  check_out_date: string;
  check_out_time: string;
  number_of_guests: number;
  deposit: 'Y' | 'N' | 'NA';
  deposit_amount: number | null;
  payment_type_id: string | null;
  comments: string;
  guest_comments: string;
  daily_price: number;
  total_rent: number | null;
  cleaning_charge: number;
  other_charge: number;
  guest_total_amount: number | null;
  owners_booking: boolean;
  police_registration: 'TO BE DONE' | 'DONE' | 'NA';
  platform_invoice: 'TO BE DONE' | 'SENT' | 'NA';
  platform_invoice_date: string | null;
  final_liquidation: 'TO BE DONE' | 'SENT' | 'NA';
  final_liquidation_date: string | null;
}

const BookingForm: React.FC<BookingFormProps> = ({
  bookingId,
  onSuccess,
  onCancel,
  readOnly = false,
}) => {
  const [loading, setLoading] = useState(false);
  const [agents, setAgents] = useState<any[]>([]);
  const [apartments, setApartments] = useState<any[]>([]);
  const [platforms, setPlatforms] = useState<any[]>([]);
  const [paymentTypes, setPaymentTypes] = useState<any[]>([]);
  const [nights, setNights] = useState(0);
  // Attachments live outside formData so they never end up in the bookings
  // insert/update payload by accident.
  const [attachments, setAttachments] = useState<string[]>([]);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [priceMode, setPriceMode] = useState<'daily' | 'total'>('daily');

  const [formData, setFormData] = useState<FormData>({
    booking_date: new Date().toISOString().split('T')[0],
    booking_ref: '',
    agent_id: '',
    apartment_id: '',
    platform_id: '',
    status: 'PENDING CONFIRMATION',
    guest_name: '',
    guest_phone: '',
    guest_email: '',
    check_in_date: '',
    check_in_time: '',
    check_out_date: '',
    check_out_time: '',
    number_of_guests: 1,
    deposit: 'NA',
    deposit_amount: null,
    payment_type_id: null,
    comments: '',
    guest_comments: '',
    daily_price: 0,
    total_rent: null,
    cleaning_charge: 0,
    other_charge: 0,
    guest_total_amount: null,
    owners_booking: false,
    police_registration: 'TO BE DONE',
    platform_invoice: 'TO BE DONE',
    platform_invoice_date: null,
    final_liquidation: 'TO BE DONE',
    final_liquidation_date: null,
  });

  useEffect(() => {
    fetchInventory();
    if (bookingId) {
      fetchBooking();
    }
  }, [bookingId]);

  useEffect(() => {
    if (formData.check_in_date && formData.check_out_date) {
      const checkIn = new Date(formData.check_in_date);
      const checkOut = new Date(formData.check_out_date);
      const calculatedNights = calculateNights(checkIn, checkOut);
      setNights(calculatedNights);

      if (formData.owners_booking) {
        const total = round2(formData.cleaning_charge + formData.other_charge);
        setFormData((prev) => ({ ...prev, daily_price: 0, total_rent: 0, guest_total_amount: total }));
      } else if (priceMode === 'daily') {
        const rent = round2(formData.daily_price * calculatedNights);
        const total = round2(rent + formData.cleaning_charge + formData.other_charge);
        setFormData((prev) => ({ ...prev, total_rent: rent, guest_total_amount: total }));
      } else {
        const rent = formData.total_rent || 0;
        const perNight = calculatedNights > 0 ? rent / calculatedNights : 0;
        const total = round2(rent + formData.cleaning_charge + formData.other_charge);
        setFormData((prev) => ({
          ...prev,
          daily_price: round2(perNight),
          guest_total_amount: total,
        }));
      }
    }
  }, [
    formData.check_in_date,
    formData.check_out_date,
    formData.daily_price,
    formData.total_rent,
    formData.cleaning_charge,
    formData.other_charge,
    formData.owners_booking,
    priceMode,
  ]);

  const fetchInventory = async () => {
    try {
      const [agentsRes, apartmentsRes, platformsRes, paymentRes] = await Promise.all(
        [
          supabase.from('inventory_agents').select('*').order('name'),
          supabase.from('inventory_apartments').select('*').order('name'),
          supabase.from('inventory_platforms').select('*').order('name'),
          supabase.from('inventory_payment_types').select('*').order('name'),
        ]
      );

      if (agentsRes.data) setAgents(agentsRes.data);
      if (platformsRes.data) setPlatforms(platformsRes.data);
      if (paymentRes.data) setPaymentTypes(paymentRes.data);

      // Agents only see apartments enabled for whichever agent(s) they're
      // assigned to (one user can be assigned to more than one agent, e.g.
      // a shared "Both" agent); admins see all.
      let allowedApartments = apartmentsRes.data || [];
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (session) {
        const { data: userRow } = await supabase
          .from('users')
          .select('role')
          .eq('id', session.user.id)
          .single();

        if (userRow?.role === 'agent') {
          const { data: agentIdRows } = await supabase
            .from('inventory_agent_users')
            .select('agent_id')
            .eq('user_id', session.user.id);

          const agentIds = (agentIdRows || []).map((r) => r.agent_id);

          if (agentIds.length > 0) {
            const { data: allowedRows } = await supabase
              .from('inventory_agent_apartments')
              .select('apartment_id')
              .in('agent_id', agentIds);

            const allowedIds = new Set((allowedRows || []).map((r) => r.apartment_id));
            allowedApartments = allowedApartments.filter((a: any) => allowedIds.has(a.id));
          } else {
            allowedApartments = [];
          }
        }
      }

      setApartments(allowedApartments);
    } catch (error) {
      toast.error('Failed to load inventory data');
    }
  };

  const fetchBooking = async () => {
    try {
      const { data, error } = await supabase
        .from('bookings')
        .select('*')
        .eq('id', bookingId)
        .single();

      if (error) throw error;
      if (data) {
        // Pick only the fields this form owns - select('*') also returns
        // generated/read-only columns (nights, id, booking_id_number,
        // inv_exp_done, ...) that would otherwise ride along in the update
        // payload below and get rejected by Postgres (nights is
        // GENERATED ALWAYS, so any explicit value in an UPDATE errors with
        // 'column "nights" can only be updated to DEFAULT').
        setFormData({
          booking_date: data.booking_date,
          booking_ref: data.booking_ref,
          agent_id: data.agent_id,
          apartment_id: data.apartment_id,
          platform_id: data.platform_id,
          status: data.status,
          guest_name: data.guest_name,
          guest_phone: data.guest_phone || '',
          guest_email: data.guest_email || '',
          check_in_date: data.check_in_date,
          check_in_time: data.check_in_time || '',
          check_out_date: data.check_out_date,
          check_out_time: data.check_out_time || '',
          number_of_guests: data.number_of_guests,
          deposit: data.deposit,
          deposit_amount: data.deposit_amount,
          payment_type_id: data.payment_type_id,
          comments: data.comments || '',
          guest_comments: data.guest_comments || '',
          daily_price: data.daily_price,
          total_rent: data.total_rent,
          cleaning_charge: data.cleaning_charge,
          other_charge: data.other_charge,
          guest_total_amount: data.guest_total_amount,
          owners_booking: data.owners_booking,
          police_registration: data.police_registration,
          platform_invoice: data.platform_invoice,
          platform_invoice_date: data.platform_invoice_date,
          final_liquidation: data.final_liquidation,
          final_liquidation_date: data.final_liquidation_date,
        });
        setAttachments(data.attachments || []);
        if (data.check_in_date && data.check_out_date) {
          const checkIn = new Date(data.check_in_date);
          const checkOut = new Date(data.check_out_date);
          setNights(calculateNights(checkIn, checkOut));
        }
      }
    } catch (error) {
      toast.error('Failed to fetch booking');
    }
  };

  const checkDateOverlap = async (): Promise<boolean> => {
    if (!formData.apartment_id || !formData.check_in_date || !formData.check_out_date) {
      return false;
    }

    try {
      const { data, error } = await supabase
        .from('bookings')
        .select('*')
        .eq('apartment_id', formData.apartment_id)
        .neq('status', 'CANCELLED');

      if (error) throw error;

      const checkIn = new Date(formData.check_in_date);
      const checkOut = new Date(formData.check_out_date);

      const hasOverlap = data?.some((booking) => {
        if (bookingId && booking.id === bookingId) return false;

        const bookingCheckIn = new Date(booking.check_in_date);
        const bookingCheckOut = new Date(booking.check_out_date);

        // Check for overlap (checkout of one can be checkin of another)
        return checkIn < bookingCheckOut && checkOut > bookingCheckIn;
      });

      return hasOverlap || false;
    } catch (error) {
      toast.error('Failed to check date availability');
      return false;
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    setLoading(true);

    try {
      // Validate required fields
      if (
        !formData.booking_ref ||
        !formData.agent_id ||
        !formData.apartment_id ||
        !formData.platform_id ||
        !formData.guest_name ||
        !formData.check_in_date ||
        !formData.check_out_date
      ) {
        toast.error('Please fill in all required fields');
        setLoading(false);
        return;
      }

      // Check for date overlap
      const hasOverlap = await checkDateOverlap();
      if (hasOverlap) {
        toast.error('This apartment already has a booking for these dates');
        setLoading(false);
        return;
      }

      // Validate dates
      const checkIn = new Date(formData.check_in_date);
      const checkOut = new Date(formData.check_out_date);
      if (checkOut <= checkIn) {
        toast.error('Check-out date must be after check-in date');
        setLoading(false);
        return;
      }

      // Empty strings aren't valid for TIME/nullable columns - convert to null
      const payload = {
        ...formData,
        attachments,
        check_in_time: formData.check_in_time || null,
        check_out_time: formData.check_out_time || null,
        platform_invoice_date: formData.platform_invoice_date || null,
        final_liquidation_date: formData.final_liquidation_date || null,
        deposit_amount: formData.deposit_amount || null,
        payment_type_id: formData.payment_type_id || null,
      };

      let savedId = bookingId;
      if (bookingId) {
        const { error } = await supabase
          .from('bookings')
          .update(payload)
          .eq('id', bookingId);

        if (error) throw error;
        toast.success('Booking updated successfully');
      } else {
        const { data, error } = await supabase
          .from('bookings')
          .insert([payload])
          .select('id')
          .single();

        if (error) throw error;
        savedId = data.id;
        toast.success('Booking created successfully');
      }

      if (pendingFiles.length > 0 && savedId) {
        const uploaded: string[] = [];
        for (const file of pendingFiles) {
          const safeName = file.name.replace(/[^\w.\-]+/g, '_');
          const path = `${savedId}/${Date.now()}-${safeName}`;
          const { error: uploadError } = await supabase.storage
            .from('booking-attachments')
            .upload(path, file, { contentType: file.type || undefined });
          if (uploadError) throw uploadError;
          uploaded.push(path);
        }
        const { error: attachError } = await supabase
          .from('bookings')
          .update({ attachments: [...attachments, ...uploaded] })
          .eq('id', savedId);
        if (attachError) throw attachError;
      }

      onSuccess();
    } catch (error: any) {
      notifyError(error);
    } finally {
      setLoading(false);
    }
  };

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>
  ) => {
    const { name, value, type } = e.target;
    const val =
      type === 'checkbox'
        ? (e.target as HTMLInputElement).checked
        : type === 'number'
        ? (value ? parseFloat(value) : 0)
        : value;

    setFormData((prev) => ({
      ...prev,
      [name]: val,
    }));
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <h2 className="text-xl font-bold text-gray-900 flex items-center gap-2">
        {readOnly && <Lock size={18} className="text-amber-700" />}
        {readOnly ? 'View Booking (blocked)' : bookingId ? 'Edit Booking' : 'Create New Booking'}
      </h2>

      <fieldset disabled={readOnly} className="space-y-6 min-w-0">

      {/* Row 1: Booking Info */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <label className="label">Booking Date *</label>
          <input
            type="date"
            name="booking_date"
            value={formData.booking_date}
            onChange={handleChange}
            className="input"
            required
          />
        </div>
        <div>
          <label className="label">Booking Reference *</label>
          <input
            type="text"
            name="booking_ref"
            value={formData.booking_ref}
            onChange={handleChange}
            className="input"
            placeholder="e.g., BOOKING123"
            required
          />
        </div>
        <div>
          <label className="label">Status</label>
          <select
            name="status"
            value={formData.status}
            onChange={handleChange}
            className="select"
          >
            <option value="CONFIRMED">Confirmed</option>
            <option value="PENDING CONFIRMATION">Pending Confirmation</option>
            <option value="DONE">Done</option>
            <option value="FINISHED">Finished</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>
      </div>

      {/* Row 2: Apartment & Platform */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <label className="label">Agent *</label>
          <select
            name="agent_id"
            value={formData.agent_id}
            onChange={handleChange}
            className="select"
            required
          >
            <option value="">Select Agent</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Apartment *</label>
          <select
            name="apartment_id"
            value={formData.apartment_id}
            onChange={handleChange}
            className="select"
            required
          >
            <option value="">Select Apartment</option>
            {apartments.map((apt) => (
              <option key={apt.id} value={apt.id}>
                {apt.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Platform *</label>
          <select
            name="platform_id"
            value={formData.platform_id}
            onChange={handleChange}
            className="select"
            required
          >
            <option value="">Select Platform</option>
            {platforms.map((plat) => (
              <option key={plat.id} value={plat.id}>
                {plat.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Row 3: Guest Info */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <label className="label">Guest Name *</label>
          <input
            type="text"
            name="guest_name"
            value={formData.guest_name}
            onChange={handleChange}
            className="input"
            required
          />
        </div>
        <div>
          <label className="label">Guest Phone</label>
          <input
            type="tel"
            name="guest_phone"
            value={formData.guest_phone}
            onChange={handleChange}
            className="input"
          />
        </div>
        <div>
          <label className="label">Guest Email</label>
          <input
            type="email"
            name="guest_email"
            value={formData.guest_email}
            onChange={handleChange}
            className="input"
          />
        </div>
      </div>

      {/* Row 4: Dates */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div>
          <label className="label">Check-in Date *</label>
          <input
            type="date"
            name="check_in_date"
            value={formData.check_in_date}
            onChange={handleChange}
            className="input"
            required
          />
        </div>
        <div>
          <label className="label">Check-in Time</label>
          <input
            type="time"
            name="check_in_time"
            value={formData.check_in_time}
            onChange={handleChange}
            className="input"
          />
        </div>
        <div>
          <label className="label">Check-out Date *</label>
          <input
            type="date"
            name="check_out_date"
            value={formData.check_out_date}
            onChange={handleChange}
            className="input"
            required
          />
        </div>
        <div>
          <label className="label">Check-out Time</label>
          <input
            type="time"
            name="check_out_time"
            value={formData.check_out_time}
            onChange={handleChange}
            className="input"
          />
        </div>
      </div>

      {/* Row 5: Guests & Deposit */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div>
          <label className="label">Number of Guests</label>
          <input
            type="number"
            inputMode="numeric"
            name="number_of_guests"
            value={formData.number_of_guests}
            onChange={handleChange}
            onFocus={(e) => e.target.select()}
            min="1"
            className="input"
          />
        </div>
        <div>
          <label className="label">Nights</label>
          <input
            type="number"
            value={nights}
            disabled
            className="input bg-gray-100"
          />
        </div>
        <div>
          <label className="label">Deposit</label>
          <select
            name="deposit"
            value={formData.deposit}
            onChange={handleChange}
            className="select"
          >
            <option value="Y">Yes</option>
            <option value="N">No</option>
            <option value="NA">N/A</option>
          </select>
        </div>
        <div>
          <label className="label">Deposit Amount</label>
          <input
            type="number"
            inputMode="decimal"
            name="deposit_amount"
            value={formData.deposit_amount || ''}
            onChange={handleChange}
            onFocus={(e) => e.target.select()}
            disabled={formData.deposit !== 'Y'}
            className="input"
            step="0.01"
          />
        </div>
      </div>

      {/* Owners booking flag */}
      <Switch
        checked={formData.owners_booking}
        onChange={(checked) => setFormData((prev) => ({ ...prev, owners_booking: checked }))}
      >
        <span className="label mb-0">Owners booking (Non chargeable)</span>
      </Switch>

      {/* Pricing Mode Toggle */}
      {!formData.owners_booking && (
        <div>
          <label className="label">Pricing Mode</label>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setPriceMode('daily')}
              className={`px-4 py-2 rounded-md text-sm font-medium transition ${
                priceMode === 'daily'
                  ? 'bg-blue-600 text-white'
                  : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
              }`}
            >
              Daily Rate
            </button>
            <button
              type="button"
              onClick={() => setPriceMode('total')}
              className={`px-4 py-2 rounded-md text-sm font-medium transition ${
                priceMode === 'total'
                  ? 'bg-blue-600 text-white'
                  : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
              }`}
            >
              Total Rent
            </button>
          </div>
        </div>
      )}

      {/* Row 6: Rent pricing */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <label className="label">
            Daily Price {formData.owners_booking ? '(N/A)' : priceMode === 'daily' ? '*' : '(calculated)'}
          </label>
          <FormattedNumberInput
            name="daily_price"
            value={formData.daily_price}
            onValueChange={(v) => setFormData((prev) => ({ ...prev, daily_price: v }))}
            className={`input ${formData.owners_booking || priceMode === 'total' ? 'bg-gray-100' : ''}`}
            required={!formData.owners_booking && priceMode === 'daily'}
            disabled={formData.owners_booking || priceMode === 'total'}
          />
        </div>
        <div>
          <label className="label">
            Total Rent {formData.owners_booking ? '(N/A)' : priceMode === 'total' ? '*' : '(calculated)'}
          </label>
          <FormattedNumberInput
            name="total_rent"
            value={formData.total_rent}
            onValueChange={(v) => setFormData((prev) => ({ ...prev, total_rent: v }))}
            className={`input ${formData.owners_booking || priceMode === 'daily' ? 'bg-gray-100' : ''}`}
            required={!formData.owners_booking && priceMode === 'total'}
            disabled={formData.owners_booking || priceMode === 'daily'}
          />
        </div>
        <div>
          <label className="label">Cleaning Charge</label>
          <FormattedNumberInput
            name="cleaning_charge"
            value={formData.cleaning_charge}
            onValueChange={(v) => setFormData((prev) => ({ ...prev, cleaning_charge: v }))}
            className="input"
          />
        </div>
      </div>

      {/* Row 7: Total Amount */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <label className="label">Other Charge</label>
          <FormattedNumberInput
            name="other_charge"
            value={formData.other_charge}
            onValueChange={(v) => setFormData((prev) => ({ ...prev, other_charge: v }))}
            className="input"
          />
        </div>
        <div>
          <label className="label">Guest Total Amount (calculated)</label>
          <FormattedNumberInput
            name="guest_total_amount"
            value={formData.guest_total_amount}
            onValueChange={() => {}}
            disabled
            className="input font-bold text-lg bg-gray-100"
          />
        </div>
        <div>
          <label className="label">Payment Type</label>
          <select
            name="payment_type_id"
            value={formData.payment_type_id || ''}
            onChange={handleChange}
            className="select"
          >
            <option value="">Select Payment Type</option>
            {paymentTypes.map((type) => (
              <option key={type.id} value={type.id}>
                {type.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Comments */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="label">Comments</label>
          <textarea
            name="comments"
            value={formData.comments}
            onChange={handleChange}
            className="input"
            rows={3}
          />
        </div>
        <div>
          <label className="label">Guest Comments</label>
          <textarea
            name="guest_comments"
            value={formData.guest_comments}
            onChange={handleChange}
            className="input"
            rows={3}
          />
        </div>
      </div>

      </fieldset>

      {/* Attachments - outside the fieldset so they can still be opened
          when the form is read-only. */}
      <div>
        <label className="label">Attachments</label>
        <ul className="space-y-1 mb-2">
          {attachments.map((path) => (
            <li key={path} className="flex items-center gap-2 text-sm">
              <Paperclip size={14} className="text-gray-500" />
              <button
                type="button"
                className="text-blue-600 hover:underline truncate"
                onClick={async () => {
                  const { data, error } = await supabase.storage
                    .from('booking-attachments')
                    .createSignedUrl(path, 60);
                  if (error || !data) return toast.error('Could not open file');
                  window.open(data.signedUrl, '_blank');
                }}
              >
                {path.split('/').pop()?.replace(/^\d+-/, '')}
              </button>
              {!readOnly && (
                <button
                  type="button"
                  title="Remove"
                  className="p-0.5 hover:bg-red-100 rounded"
                  onClick={async () => {
                    if (!confirm('Remove this attachment?')) return;
                    const next = attachments.filter((a) => a !== path);
                    // Update the booking first so a rejected change (e.g. a
                    // blocked booking) doesn't leave the file deleted.
                    if (bookingId) {
                      const { error } = await supabase
                        .from('bookings')
                        .update({ attachments: next })
                        .eq('id', bookingId);
                      if (error) return notifyError(error);
                    }
                    await supabase.storage.from('booking-attachments').remove([path]);
                    setAttachments(next);
                  }}
                >
                  <X size={14} className="text-red-600" />
                </button>
              )}
            </li>
          ))}
          {pendingFiles.map((file, i) => (
            <li key={`${file.name}-${i}`} className="flex items-center gap-2 text-sm text-gray-500">
              <Paperclip size={14} />
              <span className="truncate">{file.name} (uploaded on save)</span>
              <button
                type="button"
                title="Remove"
                className="p-0.5 hover:bg-red-100 rounded"
                onClick={() => setPendingFiles((prev) => prev.filter((_, j) => j !== i))}
              >
                <X size={14} className="text-red-600" />
              </button>
            </li>
          ))}
        </ul>
        <input
          type="file"
          multiple
          accept="image/*,.pdf,.xls,.xlsx,.doc,.docx"
          ref={fileInputRef}
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            if (files.length) setPendingFiles((prev) => [...prev, ...files]);
            e.target.value = '';
          }}
        />
        {!readOnly && (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="btn-secondary flex items-center gap-2 w-fit"
          >
            <Plus size={16} />
            Attach File
          </button>
        )}
      </div>

      {/* Buttons */}
      <div className="flex gap-3 justify-end">
        <button
          type="button"
          onClick={onCancel}
          className="btn-secondary"
          disabled={loading}
        >
          {readOnly ? 'Close' : 'Cancel'}
        </button>
        {!readOnly && (
          <button
            type="submit"
            className="btn-primary"
            disabled={loading}
          >
            {loading ? 'Saving...' : bookingId ? 'Update Booking' : 'Create Booking'}
          </button>
        )}
      </div>
    </form>
  );
}

export default BookingForm;
