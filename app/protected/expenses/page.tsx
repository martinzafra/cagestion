'use client';

import React, { useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Plus, Trash2, Pencil, Paperclip, X, ChevronUp, ChevronDown, FileSpreadsheet } from 'lucide-react';
import toast from 'react-hot-toast';
import { formatDate, formatCurrency, formatBookingDateRange } from '@/lib/calculations';
import { getApartmentColorMap } from '@/lib/apartmentColors';
import { fetchAllowedApartments } from '@/lib/apartmentAccess';
import {
  fetchCurrentUserProfile,
  isBookingLocked,
  notifyError,
  showBlockedBookingPopup,
  RESTRICTED_EXPENSE_TYPES,
} from '@/lib/permissions';
import { compareSortValues } from '@/lib/sort';
import { exportToExcel } from '@/lib/exportExcel';
import ApartmentChipFilter from '@/components/ApartmentChipFilter';
import MoneyInput from '@/components/MoneyInput';

type SortColumn =
  | 'expense_type'
  | 'category'
  | 'vendor'
  | 'expense_date'
  | 'apartment'
  | 'amount'
  | 'vat'
  | 'total'
  | 'guest_name';

// Display text for the grid - the underlying expense_type value stays
// OWNERS EXPENSE (a plain enum literal can't hold an apostrophe).
const EXPENSE_TYPE_LABELS: Record<string, string> = {
  'OWNERS EXPENSE': "Owner's Expense",
};

const blankFormData = {
  expense_type: 'INVOICE' as 'INVOICE' | 'PAYMENT' | 'OWNERS EXPENSE',
  expense_category_id: '',
  vendor: '',
  expense_date: new Date().toISOString().split('T')[0],
  invoice_number: '',
  amount: 0,
  vat: 0,
  apartment_id: '',
  booking_id: '',
  comments: '',
  attachment_url: '',
};

export default function ExpensesPage() {
  const [userRole, setUserRole] = useState('');
  const [restricted, setRestricted] = useState(false);
  // id -> display name, for the "Created by / Last edited by" audit labels.
  const [userNames, setUserNames] = useState<Record<string, string>>({});
  const [expenses, setExpenses] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingExpenseId, setEditingExpenseId] = useState<string | undefined>(undefined);
  const [apartments, setApartments] = useState<any[]>([]);
  const [expenseTypes, setExpenseTypes] = useState<any[]>([]);
  const [bookings, setBookings] = useState<any[]>([]);
  const [apartmentFilterIds, setApartmentFilterIds] = useState<Set<string>>(new Set());
  const formFileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingAttachmentFile, setPendingAttachmentFile] = useState<File | null>(null);
  // Vendor field toggles between picking an existing name and typing a new one.
  const [isNewVendor, setIsNewVendor] = useState(false);

  const [listFilters, setListFilters] = useState({
    expense_type: '',
    expense_category_id: '',
    dateFrom: '',
    dateTo: '',
    search: '',
  });
  const [sortColumn, setSortColumn] = useState<SortColumn | null>(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');

  const [formData, setFormData] = useState(blankFormData);

  useEffect(() => {
    fetchData();
    fetchCurrentUserProfile().then((p) => {
      setUserRole(p.role);
      setRestricted(p.restricted);
    });
    supabase.rpc('get_user_display_names').then(({ data }) => {
      const map: Record<string, string> = {};
      (data || []).forEach((u: any) => (map[u.id] = u.name));
      setUserNames(map);
    });
    // Booking phases change on the To Do screen; if this tab was left open
    // (or served from Next's client-side route cache on back-navigation),
    // catch up on refocus so the Booking allocation picker isn't stale.
    const handleFocus = () => fetchBookings();
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, []);

  const fetchData = async () => {
    try {
      setLoading(true);
      const [expRes, allowedApartments, typesRes, bookingsRes] = await Promise.all([
        supabase
          .from('expenses')
          .select(`
            *,
            apartment:inventory_apartments(name),
            category:inventory_expense_types(name),
            booking:bookings(guest_name, status, check_out_date)
          `)
          .order('expense_date', { ascending: false }),
        fetchAllowedApartments(),
        supabase.from('inventory_expense_types').select('*').order('name'),
        supabase
          .from('bookings')
          .select('id, guest_name, booking_ref, check_in_date, check_out_date, status, apartment_id')
          .order('check_in_date', { ascending: false }),
      ]);

      if (expRes.data) setExpenses(expRes.data);
      setApartments(allowedApartments);
      setApartmentFilterIds((prev) =>
        prev.size === 0
          ? new Set(allowedApartments.filter((a: any) => a.active !== false).map((a: any) => a.id))
          : prev
      );
      if (typesRes.data) setExpenseTypes(typesRes.data);
      if (bookingsRes.data) setBookings(bookingsRes.data);
    } catch (error) {
      toast.error('Failed to fetch data');
    } finally {
      setLoading(false);
    }
  };

  // Bookings change status/phase on the To Do screen while this page may
  // already be mounted (e.g. left open in another tab, or served from
  // Next.js's client-side route cache on back-navigation), so the
  // Booking allocation picker can go stale. Re-fetch fresh right before
  // showing it, rather than relying only on the page's initial load.
  const fetchBookings = async () => {
    const { data, error } = await supabase
      .from('bookings')
      .select('id, guest_name, booking_ref, check_in_date, check_out_date, status, apartment_id')
      .order('check_in_date', { ascending: false });
    if (error) {
      toast.error('Failed to refresh bookings');
      return;
    }
    setBookings(data || []);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Apartment is required unless this is a General Expense (no booking
    // allocation) - a truly general cost isn't tied to any one property.
    if (
      (formData.booking_id && !formData.apartment_id) ||
      !formData.expense_category_id ||
      !formData.vendor
    ) {
      toast.error('Please fill in all required fields');
      return;
    }

    if (restricted) {
      if (!RESTRICTED_EXPENSE_TYPES.includes(formData.expense_type)) {
        toast.error('You can only create or edit Invoice or Payment expenses');
        return;
      }
      if (!formData.booking_id) {
        toast.error('Expenses must be linked to a booking');
        return;
      }
      if (isBookingLocked(bookings.find((b) => b.id === formData.booking_id))) {
        showBlockedBookingPopup();
        return;
      }
    }

    if (formData.booking_id) {
      const linkedBooking = bookings.find((b) => b.id === formData.booking_id);
      if (linkedBooking?.status === 'FINISHED') {
        const proceed = confirm(
          'The booking is marked as FINISHED so it has been liquidated. Are you sure you want to modify the expense?'
        );
        if (!proceed) return;
      }
    }

    try {
      const payload = {
        expense_type: formData.expense_type,
        expense_category_id: formData.expense_category_id,
        vendor: formData.vendor,
        expense_date: formData.expense_date,
        invoice_number: formData.invoice_number || null,
        amount: formData.amount,
        vat: formData.vat || 0,
        apartment_id: formData.apartment_id || null,
        booking_id: formData.booking_id || null,
        comments: formData.comments || null,
        attachment_url: formData.attachment_url || null,
      };

      let expenseId = editingExpenseId;

      if (editingExpenseId) {
        const { error } = await supabase
          .from('expenses')
          .update(payload)
          .eq('id', editingExpenseId);
        if (error) throw error;
        toast.success('Expense updated');
      } else {
        const { data, error } = await supabase
          .from('expenses')
          .insert([payload])
          .select()
          .single();
        if (error) throw error;
        expenseId = data.id;
        toast.success('Expense recorded');
      }

      if (pendingAttachmentFile && expenseId) {
        const ext = pendingAttachmentFile.name.split('.').pop();
        const path = `${expenseId}/${Date.now()}.${ext}`;
        const { error: uploadError } = await supabase.storage
          .from('expense-attachments')
          .upload(path, pendingAttachmentFile, { upsert: true });
        if (uploadError) throw uploadError;

        const { error: attachError } = await supabase
          .from('expenses')
          .update({ attachment_url: path })
          .eq('id', expenseId);
        if (attachError) throw attachError;
      }

      setShowForm(false);
      setEditingExpenseId(undefined);
      setPendingAttachmentFile(null);
      setIsNewVendor(false);
      fetchData();
      setFormData(blankFormData);
    } catch (error: any) {
      notifyError(error);
    }
  };

  // Restricted users may only touch Invoice/Payment expenses tied to a
  // booking (and only while that booking isn't blocked).
  const canEditExpense = (exp: any) =>
    !restricted || (RESTRICTED_EXPENSE_TYPES.includes(exp.expense_type) && !!exp.booking_id);

  const handleEditExpense = (id: string) => {
    const exp = expenses.find((e) => e.id === id);
    if (!exp) return;
    if (!canEditExpense(exp)) return;
    if (restricted && isBookingLocked(exp.booking)) {
      showBlockedBookingPopup();
      return;
    }

    fetchBookings();
    setEditingExpenseId(id);
    setFormData({
      expense_type: exp.expense_type,
      expense_category_id: exp.expense_category_id,
      vendor: exp.vendor,
      expense_date: exp.expense_date,
      invoice_number: exp.invoice_number || '',
      amount: exp.amount,
      vat: exp.vat || 0,
      apartment_id: exp.apartment_id || '',
      booking_id: exp.booking_id || '',
      comments: exp.comments || '',
      attachment_url: exp.attachment_url || '',
    });
    setPendingAttachmentFile(null);
    setIsNewVendor(false);
    setShowForm(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this expense?')) return;

    try {
      const { error } = await supabase
        .from('expenses')
        .delete()
        .eq('id', id);

      if (error) throw error;
      toast.success('Expense deleted');
      fetchData();
    } catch (error: any) {
      toast.error(error.message);
    }
  };

  const handleViewAttachment = async (path: string) => {
    try {
      const { data, error } = await supabase.storage
        .from('expense-attachments')
        .createSignedUrl(path, 60);
      if (error) throw error;
      if (data?.signedUrl) window.open(data.signedUrl, '_blank');
    } catch (error: any) {
      toast.error(error.message || 'Failed to open attachment');
    }
  };

  const handleRemoveFormAttachment = async () => {
    if (!editingExpenseId || !formData.attachment_url) return;
    if (!confirm('Remove this attachment?')) return;
    try {
      // Clear the reference first so a rejected change doesn't leave the
      // expense pointing at a deleted file.
      const { error } = await supabase
        .from('expenses')
        .update({ attachment_url: null })
        .eq('id', editingExpenseId);
      if (error) throw error;
      await supabase.storage.from('expense-attachments').remove([formData.attachment_url]);

      setFormData((prev) => ({ ...prev, attachment_url: '' }));
      toast.success('Attachment removed');
    } catch (error: any) {
      notifyError(error, 'Failed to remove attachment');
    }
  };

  const userName = (id?: string | null) => (id ? userNames[id] || 'Unknown user' : '—');

  const formatStamp = (iso?: string | null) =>
    iso
      ? new Date(iso).toLocaleString('en-GB', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';

  // "Created by X on ... · Last edited by Y on ..." (stamped by the database).
  const auditText = (exp: any) => {
    const created = `Created by ${userName(exp.created_by)}${
      exp.created_at ? ` on ${formatStamp(exp.created_at)}` : ''
    }`;
    return exp.updated_by
      ? `${created} · Last edited by ${userName(exp.updated_by)} on ${formatStamp(exp.updated_at)}`
      : created;
  };

  const toggleApartmentFilter = (id: string) => {
    setApartmentFilterIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const apartmentColorMap = getApartmentColorMap(apartments);
  const activeApartments = apartments.filter((a) => a.active !== false);

  const filteredExpenses = expenses.filter((exp) => {
    // General expenses (no apartment) always show. Inactive apartments have
    // no filter chip to toggle, so their data always passes through too.
    if (exp.apartment_id) {
      const apt = apartments.find((a) => a.id === exp.apartment_id);
      const isActive = apt ? apt.active !== false : true;
      if (isActive && apartments.length > 0 && !apartmentFilterIds.has(exp.apartment_id))
        return false;
    }
    if (listFilters.expense_type && exp.expense_type !== listFilters.expense_type) return false;
    if (
      listFilters.expense_category_id &&
      exp.expense_category_id !== listFilters.expense_category_id
    )
      return false;
    if (listFilters.dateFrom && exp.expense_date < listFilters.dateFrom) return false;
    if (listFilters.dateTo && exp.expense_date > listFilters.dateTo) return false;
    if (listFilters.search) {
      const q = listFilters.search.toLowerCase();
      const matches =
        exp.vendor?.toLowerCase().includes(q) ||
        exp.booking?.guest_name?.toLowerCase().includes(q) ||
        (exp.invoice_number || '').toLowerCase().includes(q);
      if (!matches) return false;
    }
    return true;
  });

  const handleExport = () => {
    exportToExcel('expenses', sortedExpenses, [
      { header: 'Type', value: (e) => e.expense_type },
      { header: 'Category', value: (e) => e.category?.name },
      { header: 'Vendor', value: (e) => e.vendor },
      { header: 'Date', value: (e) => e.expense_date },
      { header: 'Invoice #', value: (e) => e.invoice_number },
      { header: 'Apartment', value: (e) => e.apartment?.name },
      { header: 'Booking / Guest', value: (e) => e.booking?.guest_name || 'General' },
      { header: 'Amount €', value: (e) => e.amount },
      { header: 'VAT €', value: (e) => e.vat },
      { header: 'Total €', value: (e) => e.total },
      { header: 'Comments', value: (e) => e.comments },
      { header: 'Has Attachment', value: (e) => (e.attachment_url ? 'Yes' : 'No') },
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

  const getSortValue = (exp: any, column: SortColumn) => {
    switch (column) {
      case 'expense_type':
        return exp.expense_type || '';
      case 'category':
        return exp.category?.name?.toLowerCase() || '';
      case 'vendor':
        return exp.vendor?.toLowerCase() || '';
      case 'expense_date':
        return exp.expense_date || '';
      case 'apartment':
        return exp.apartment?.name?.toLowerCase() || '';
      case 'amount':
        return exp.amount || 0;
      case 'vat':
        return exp.vat || 0;
      case 'total':
        return exp.total || 0;
      case 'guest_name':
        return exp.booking?.guest_name?.toLowerCase() || '';
      default:
        return '';
    }
  };

  const sortedExpenses = sortColumn
    ? [...filteredExpenses].sort((a, b) => {
        const cmp = compareSortValues(getSortValue(a, sortColumn), getSortValue(b, sortColumn));
        return sortDirection === 'asc' ? cmp : -cmp;
      })
    : filteredExpenses;

  // Vendors are scoped to the Type + Category combo, so switching either
  // resets the list to only names actually used for that pairing before.
  const vendorOptions = Array.from(
    new Set(
      expenses
        .filter(
          (exp) =>
            exp.expense_type === formData.expense_type &&
            exp.expense_category_id === formData.expense_category_id
        )
        .map((exp) => exp.vendor)
        .filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));

  const expenseTotals = sortedExpenses.reduce(
    (acc, exp) => ({
      amount: acc.amount + (exp.amount || 0),
      vat: acc.vat + (exp.vat || 0),
      total: acc.total + (exp.total || 0),
    }),
    { amount: 0, vat: 0, total: 0 }
  );

  const SortableHeader: React.FC<{
    column: SortColumn;
    children: React.ReactNode;
    align?: 'left' | 'right';
  }> = ({ column, children, align = 'left' }) => (
    <th
      className={`cursor-pointer select-none hover:bg-gray-200 ${
        align === 'right' ? 'text-right' : ''
      }`}
      onClick={() => handleSort(column)}
    >
      <span className="inline-flex items-center gap-1">
        {children}
        {sortColumn === column &&
          (sortDirection === 'asc' ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
      </span>
    </th>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Expenses</h1>
          <p className="text-gray-600 mt-1">Track all property-related costs</p>
        </div>
        <div className="flex items-center gap-2">
          {userRole === 'admin' && (
            <button onClick={handleExport} className="btn-secondary flex items-center gap-2">
              <FileSpreadsheet size={18} />
              Export
            </button>
          )}
          <button
            onClick={() => {
              fetchBookings();
              setEditingExpenseId(undefined);
              setFormData(blankFormData);
              setPendingAttachmentFile(null);
              setIsNewVendor(false);
              setShowForm((prev) => !prev);
            }}
            className="btn-primary flex items-center gap-2"
          >
            <Plus size={18} />
            New Expense
          </button>
        </div>
      </div>

      {showForm && (
        <div className="card">
          <h2 className="text-xl font-bold mb-4">
            {editingExpenseId ? 'Edit Expense' : 'Record Expense'}
          </h2>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="label">Type *</label>
                <select
                  value={formData.expense_type}
                  onChange={(e) => {
                    setIsNewVendor(false);
                    setFormData({
                      ...formData,
                      expense_type: e.target.value as 'INVOICE' | 'PAYMENT' | 'OWNERS EXPENSE',
                      vendor: '',
                    });
                  }}
                  className="select"
                >
                  <option value="INVOICE">Invoice</option>
                  <option value="PAYMENT">Payment</option>
                  {!restricted && <option value="OWNERS EXPENSE">Owner's Expense</option>}
                </select>
              </div>
              <div>
                <label className="label">Category *</label>
                <select
                  value={formData.expense_category_id}
                  onChange={(e) => {
                    setIsNewVendor(false);
                    setFormData({
                      ...formData,
                      expense_category_id: e.target.value,
                      vendor: '',
                    });
                  }}
                  className="select"
                  required
                >
                  <option value="">Select Category</option>
                  {expenseTypes.map((type) => (
                    <option key={type.id} value={type.id}>
                      {type.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="label">Vendor *</label>
                {isNewVendor ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={formData.vendor}
                      onChange={(e) =>
                        setFormData({ ...formData, vendor: e.target.value })
                      }
                      className="input"
                      placeholder="New vendor name"
                      autoFocus
                      required
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setIsNewVendor(false);
                        setFormData({ ...formData, vendor: '' });
                      }}
                      className="text-sm text-blue-600 hover:underline whitespace-nowrap"
                    >
                      Choose existing
                    </button>
                  </div>
                ) : (
                  <select
                    value={formData.vendor}
                    onChange={(e) => {
                      if (e.target.value === '__new__') {
                        setIsNewVendor(true);
                        setFormData({ ...formData, vendor: '' });
                      } else {
                        setFormData({ ...formData, vendor: e.target.value });
                      }
                    }}
                    className="select"
                    required
                  >
                    <option value="">
                      {formData.expense_category_id ? 'Select Vendor' : 'Select Category first'}
                    </option>
                    {vendorOptions.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                    <option value="__new__">+ Add new vendor...</option>
                  </select>
                )}
              </div>
              <div>
                <label className="label">Date *</label>
                <input
                  type="date"
                  value={formData.expense_date}
                  onChange={(e) =>
                    setFormData({ ...formData, expense_date: e.target.value })
                  }
                  className="input"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="label">Amount € *</label>
                <MoneyInput
                  value={formData.amount}
                  onValueChange={(amount) => setFormData({ ...formData, amount })}
                  allowNegative
                  className="input"
                  required
                />
              </div>
              <div>
                <label className="label">VAT €</label>
                <MoneyInput
                  value={formData.vat}
                  onValueChange={(vat) => setFormData({ ...formData, vat })}
                  allowNegative
                  className="input"
                />
              </div>
              <div>
                <label className="label">Invoice #</label>
                <input
                  type="text"
                  value={formData.invoice_number}
                  onChange={(e) =>
                    setFormData({ ...formData, invoice_number: e.target.value })
                  }
                  className="input"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="label">
                  Apartment{formData.booking_id || restricted ? ' *' : ''}
                </label>
                <select
                  value={formData.apartment_id}
                  onChange={(e) =>
                    setFormData({ ...formData, apartment_id: e.target.value })
                  }
                  className="select"
                  required={!!formData.booking_id || restricted}
                >
                  <option value="">
                    {formData.booking_id || restricted ? 'Select Apartment' : 'General (no apartment)'}
                  </option>
                  {apartments.map((apt) => (
                    <option key={apt.id} value={apt.id}>
                      {apt.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">Booking allocation{restricted ? ' *' : ''}</label>
                <select
                  value={formData.booking_id}
                  onChange={(e) =>
                    setFormData({ ...formData, booking_id: e.target.value })
                  }
                  className="select"
                  required={restricted}
                >
                  {/* Restricted users can't record general expenses, and can
                      only pick bookings that aren't blocked. */}
                  <option value="">{restricted ? 'Select Booking' : 'General Expense'}</option>
                  {bookings
                    .filter(
                      (b) =>
                        (!formData.apartment_id || b.apartment_id === formData.apartment_id) &&
                        (b.id === formData.booking_id ||
                          (restricted
                            ? !isBookingLocked(b)
                            : b.status !== 'FINISHED' && b.status !== 'CANCELLED'))
                    )
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.guest_name}, {formatBookingDateRange(b.check_in_date, b.check_out_date)}, {b.booking_ref}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            <div>
              <label className="label">Comments</label>
              <textarea
                value={formData.comments}
                onChange={(e) =>
                  setFormData({ ...formData, comments: e.target.value })
                }
                className="input"
                rows={3}
              />
            </div>

            <div>
              <label className="label">Invoice / Receipt Attachment</label>
              <input
                type="file"
                accept="image/*,.pdf,.xls,.xlsx,.doc,.docx"
                ref={formFileInputRef}
                className="hidden"
                onChange={(e) => setPendingAttachmentFile(e.target.files?.[0] || null)}
              />
              {pendingAttachmentFile ? (
                <div className="flex items-center gap-2 text-sm text-gray-700">
                  <Paperclip size={16} className="text-gray-600" />
                  <span>{pendingAttachmentFile.name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingAttachmentFile(null);
                      if (formFileInputRef.current) formFileInputRef.current.value = '';
                    }}
                    title="Discard selected file"
                    className="p-1 hover:bg-red-100 rounded"
                  >
                    <X size={14} className="text-red-500" />
                  </button>
                </div>
              ) : formData.attachment_url ? (
                <div className="flex items-center gap-2 text-sm text-gray-700">
                  <button
                    type="button"
                    onClick={() => handleViewAttachment(formData.attachment_url)}
                    className="flex items-center gap-1 hover:underline"
                  >
                    <Paperclip size={16} className="text-gray-600" />
                    View attachment
                  </button>
                  <button
                    type="button"
                    onClick={handleRemoveFormAttachment}
                    title="Remove attachment"
                    className="p-1 hover:bg-red-100 rounded"
                  >
                    <X size={14} className="text-red-500" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => formFileInputRef.current?.click()}
                  className="btn-secondary flex items-center gap-2 w-fit"
                >
                  <Plus size={16} />
                  Attach File
                </button>
              )}
            </div>

            {editingExpenseId &&
              (() => {
                const exp = expenses.find((e) => e.id === editingExpenseId);
                return exp ? <p className="text-xs text-gray-500">{auditText(exp)}</p> : null;
              })()}

            <div className="flex gap-3">
              <button type="submit" className="btn-primary">
                {editingExpenseId ? 'Update Expense' : 'Record Expense'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setEditingExpenseId(undefined);
                  setPendingAttachmentFile(null);
                }}
                className="btn-secondary"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-12">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
        </div>
      ) : (
        <>
          {/* Filter line */}
          <div className="card space-y-3">
            <div>
              <label className="text-xs text-gray-500 block mb-1.5">Apartment</label>
              <ApartmentChipFilter
                apartments={activeApartments}
                selectedIds={apartmentFilterIds}
                onToggle={toggleApartmentFilter}
                colorMap={apartmentColorMap}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3 items-start">
              <select
                value={listFilters.expense_type}
                onChange={(e) =>
                  setListFilters({ ...listFilters, expense_type: e.target.value })
                }
                className="select"
              >
                <option value="">All Types</option>
                <option value="INVOICE">Invoice</option>
                <option value="PAYMENT">Payment</option>
                <option value="OWNERS EXPENSE">Owner's Expense</option>
              </select>
              <select
                value={listFilters.expense_category_id}
                onChange={(e) =>
                  setListFilters({ ...listFilters, expense_category_id: e.target.value })
                }
                className="select"
              >
                <option value="">All Categories</option>
                {expenseTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </select>
              <div>
                <input
                  type="date"
                  title="Date from"
                  value={listFilters.dateFrom}
                  onChange={(e) => setListFilters({ ...listFilters, dateFrom: e.target.value })}
                  className="input"
                />
              </div>
              <div>
                <input
                  type="date"
                  title="Date to"
                  value={listFilters.dateTo}
                  onChange={(e) => setListFilters({ ...listFilters, dateTo: e.target.value })}
                  className="input"
                />
              </div>
              <input
                type="text"
                placeholder="Search vendor, guest or invoice #..."
                value={listFilters.search}
                onChange={(e) => setListFilters({ ...listFilters, search: e.target.value })}
                className="input"
              />
            </div>
          </div>

          <div className="card">
          <div className="hidden md:block overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <SortableHeader column="expense_type">Type</SortableHeader>
                <SortableHeader column="category">Category</SortableHeader>
                <SortableHeader column="vendor">Vendor</SortableHeader>
                <SortableHeader column="expense_date">Date</SortableHeader>
                <SortableHeader column="apartment">Apartment</SortableHeader>
                <SortableHeader column="amount" align="right">Amount €</SortableHeader>
                <SortableHeader column="vat" align="right">VAT €</SortableHeader>
                <SortableHeader column="total" align="right">Total €</SortableHeader>
                <SortableHeader column="guest_name">Booking</SortableHeader>
                <th>Created by</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {sortedExpenses.length === 0 ? (
                <tr>
                  <td colSpan={11} className="text-center py-8 text-gray-500">
                    No expenses recorded
                  </td>
                </tr>
              ) : (
                sortedExpenses.map((exp) => (
                  <tr key={exp.id}>
                    <td className="text-sm">{EXPENSE_TYPE_LABELS[exp.expense_type] || exp.expense_type}</td>
                    <td>{exp.category?.name}</td>
                    <td className="font-medium">{exp.vendor}</td>
                    <td>{formatDate(exp.expense_date)}</td>
                    <td>{exp.apartment?.name || 'General'}</td>
                    <td className="text-right">{formatCurrency(exp.amount)}</td>
                    <td className="text-right">{formatCurrency(exp.vat)}</td>
                    <td className="font-semibold text-right">{formatCurrency(exp.total)}</td>
                    <td>{exp.booking?.guest_name || 'General'}</td>
                    <td className="text-sm" title={auditText(exp)}>
                      <div>{userName(exp.created_by)}</div>
                      {exp.updated_by && (
                        <div className="text-xs text-gray-400">
                          edited by {userName(exp.updated_by)}
                        </div>
                      )}
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className="flex gap-1">
                        <span className="w-6 flex justify-center">
                          {exp.attachment_url && (
                            <button
                              type="button"
                              onClick={() => handleViewAttachment(exp.attachment_url)}
                              title="View attachment"
                              className="p-1 hover:bg-gray-100 rounded"
                            >
                              <Paperclip size={16} className="text-gray-600" />
                            </button>
                          )}
                        </span>
                        {canEditExpense(exp) && (
                          <button
                            onClick={() => handleEditExpense(exp.id)}
                            className="p-1 hover:bg-blue-100 rounded"
                          >
                            <Pencil size={16} className="text-blue-600" />
                          </button>
                        )}
                        {!restricted && (
                          <button
                            onClick={() => handleDelete(exp.id)}
                            className="p-1 hover:bg-red-100 rounded"
                          >
                            <Trash2 size={16} className="text-red-600" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {sortedExpenses.length > 0 && (
              <tfoot>
                <tr className="font-semibold border-t-2">
                  <td colSpan={5} className="text-right">Total</td>
                  <td className="text-right">{formatCurrency(expenseTotals.amount)}</td>
                  <td className="text-right">{formatCurrency(expenseTotals.vat)}</td>
                  <td className="text-right">{formatCurrency(expenseTotals.total)}</td>
                  <td></td>
                  <td></td>
                  <td></td>
                </tr>
              </tfoot>
            )}
          </table>
          </div>

          {/* Mobile cards */}
          <div className="md:hidden space-y-3">
            {sortedExpenses.length === 0 ? (
              <p className="text-center py-8 text-gray-500">No expenses recorded</p>
            ) : (
              <>
                <div className="border border-gray-200 rounded-2xl p-3 bg-gray-50">
                  <div className="flex justify-between text-sm font-semibold">
                    <span>Total</span>
                    <span>{formatCurrency(expenseTotals.total)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-gray-500 mt-1">
                    <span>Amount {formatCurrency(expenseTotals.amount)}</span>
                    <span>VAT {formatCurrency(expenseTotals.vat)}</span>
                  </div>
                </div>
                {sortedExpenses.map((exp) => (
                  <div key={exp.id} className="border border-gray-200 rounded-2xl p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-medium">{exp.vendor}</div>
                        <div className="text-gray-400 text-xs">
                          {EXPENSE_TYPE_LABELS[exp.expense_type] || exp.expense_type} · {exp.category?.name}
                        </div>
                      </div>
                      <div className="font-semibold shrink-0">{formatCurrency(exp.total)}</div>
                    </div>

                    <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm mt-3 pt-3 border-t border-gray-100">
                      <div>
                        <div className="text-xs text-gray-500">Date</div>
                        <div className="font-medium">{formatDate(exp.expense_date)}</div>
                      </div>
                      <div>
                        <div className="text-xs text-gray-500">Apartment</div>
                        <div className="font-medium">{exp.apartment?.name || 'General'}</div>
                      </div>
                      <div>
                        <div className="text-xs text-gray-500">Amount €</div>
                        <div className="font-medium">{formatCurrency(exp.amount)}</div>
                      </div>
                      <div>
                        <div className="text-xs text-gray-500">VAT €</div>
                        <div className="font-medium">{formatCurrency(exp.vat)}</div>
                      </div>
                      <div className="col-span-full">
                        <div className="text-xs text-gray-500">Booking</div>
                        <div className="font-medium">{exp.booking?.guest_name || 'General'}</div>
                      </div>
                      <div className="col-span-full text-xs text-gray-500">{auditText(exp)}</div>
                    </div>

                    <div className="flex justify-end gap-1 mt-3 pt-3 border-t border-gray-100">
                      {exp.attachment_url && (
                        <button
                          type="button"
                          onClick={() => handleViewAttachment(exp.attachment_url)}
                          title="View attachment"
                          className="p-1.5 hover:bg-gray-100 rounded"
                        >
                          <Paperclip size={18} className="text-gray-600" />
                        </button>
                      )}
                      {canEditExpense(exp) && (
                        <button
                          onClick={() => handleEditExpense(exp.id)}
                          className="p-1.5 hover:bg-blue-100 rounded"
                        >
                          <Pencil size={18} className="text-blue-600" />
                        </button>
                      )}
                      {!restricted && (
                        <button
                          onClick={() => handleDelete(exp.id)}
                          className="p-1.5 hover:bg-red-100 rounded"
                        >
                          <Trash2 size={18} className="text-red-600" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </>
            )}
          </div>
          </div>
        </>
      )}
    </div>
  );
}
