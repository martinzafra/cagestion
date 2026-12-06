'use client';

import React, { useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Plus, Trash2, Pencil, FileSpreadsheet, ChevronUp, ChevronDown, Paperclip, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { formatDate, formatCurrency, round2 } from '@/lib/calculations';
import { getApartmentColorMap } from '@/lib/apartmentColors';
import { fetchAllowedApartments } from '@/lib/apartmentAccess';
import { fetchCurrentUserProfile } from '@/lib/permissions';
import { compareSortValues } from '@/lib/sort';
import { exportToExcel } from '@/lib/exportExcel';
import ApartmentChipFilter from '@/components/ApartmentChipFilter';
import Switch from '@/components/Switch';

type SortColumn =
  | 'revenue_type'
  | 'invoice_number'
  | 'revenue_date'
  | 'guest_name'
  | 'apartment'
  | 'item'
  | 'total_services'
  | 'commission_percentage'
  | 'amount'
  | 'amount_with_vat'
  | 'status';

const blankFormData = {
  revenue_type: 'INVOICE' as 'INVOICE' | 'COLLECTION',
  invoice_number: '',
  revenue_date: new Date().toISOString().split('T')[0],
  apartment_id: '',
  booking_id: '',
  invoice_item_id: '',
  total_services: 0,
  commission_percentage: 0,
  vat: 0,
  issued: false,
  attachment_url: '',
};

export default function RevenuePage() {
  const [userRole, setUserRole] = useState('');
  const [restricted, setRestricted] = useState(false);
  const [revenues, setRevenues] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingRevenueId, setEditingRevenueId] = useState<string | undefined>(undefined);
  const [apartments, setApartments] = useState<any[]>([]);
  const [bookings, setBookings] = useState<any[]>([]);
  const [invoiceItems, setInvoiceItems] = useState<any[]>([]);

  const [listFilters, setListFilters] = useState({
    revenue_type: '',
    status: '',
    dateFrom: '',
    dateTo: '',
    search: '',
  });
  const [apartmentFilterIds, setApartmentFilterIds] = useState<Set<string>>(new Set());
  const formFileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingAttachmentFile, setPendingAttachmentFile] = useState<File | null>(null);

  const [formData, setFormData] = useState(blankFormData);

  const [sortColumn, setSortColumn] = useState<SortColumn | null>(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');

  useEffect(() => {
    fetchData();
    fetchCurrentUserProfile().then((p) => {
      setUserRole(p.role);
      setRestricted(p.restricted);
    });
  }, []);

  const fetchData = async () => {
    try {
      setLoading(true);
      const [revenueRes, allowedApartments, bookingsRes, itemsRes] = await Promise.all([
        supabase
          .from('revenue_invoicing')
          .select(`
            *,
            apartment:inventory_apartments(name),
            booking:bookings(guest_name, check_in_date, booking_ref),
            item:inventory_invoice_items(name)
          `)
          .order('revenue_date', { ascending: false }),
        fetchAllowedApartments(),
        supabase
          .from('bookings')
          .select('id, guest_name, check_in_date, booking_ref, apartment_id, status, guest_total_amount')
          .order('check_in_date', { ascending: false }),
        supabase.from('inventory_invoice_items').select('*').order('name'),
      ]);

      if (revenueRes.data) setRevenues(revenueRes.data);
      setApartments(allowedApartments);
      setApartmentFilterIds((prev) =>
        prev.size === 0
          ? new Set(allowedApartments.filter((a: any) => a.active !== false).map((a: any) => a.id))
          : prev
      );
      if (bookingsRes.data) setBookings(bookingsRes.data);
      if (itemsRes.data) setInvoiceItems(itemsRes.data);
    } catch (error) {
      toast.error('Failed to fetch data');
    } finally {
      setLoading(false);
    }
  };

  // Cleaning&Laundry and Other are typed as a direct subtotal, stored with
  // commission_percentage pinned to 100 (see isDirectSubtotalItem below).
  const isDirectItemId = (invoiceItemId: string) => {
    const name = invoiceItems.find((i) => i.id === invoiceItemId)?.name;
    return name === 'Cleaning&Laundry' || name === 'Other';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!formData.booking_id || !formData.apartment_id || !formData.invoice_item_id) {
      toast.error('Please fill in all required fields');
      return;
    }

    try {
      const payload = {
        revenue_type: formData.revenue_type,
        invoice_number: formData.invoice_number || null,
        revenue_date: formData.revenue_date,
        apartment_id: formData.apartment_id,
        booking_id: formData.booking_id,
        invoice_item_id: formData.invoice_item_id,
        total_services: formData.total_services,
        commission_percentage: isDirectItemId(formData.invoice_item_id)
          ? 100
          : formData.commission_percentage,
        vat: formData.vat || 0,
        issued: formData.issued,
        attachment_url: formData.attachment_url || null,
      };

      let revenueId = editingRevenueId;

      if (editingRevenueId) {
        const { error } = await supabase
          .from('revenue_invoicing')
          .update(payload)
          .eq('id', editingRevenueId);
        if (error) throw error;
        toast.success('Revenue entry updated');
      } else {
        const { data, error } = await supabase
          .from('revenue_invoicing')
          .insert([payload])
          .select()
          .single();
        if (error) throw error;
        revenueId = data.id;
        toast.success('Revenue entry created');
      }

      if (pendingAttachmentFile && revenueId) {
        const ext = pendingAttachmentFile.name.split('.').pop();
        const path = `${revenueId}/${Date.now()}.${ext}`;
        const { error: uploadError } = await supabase.storage
          .from('revenue-attachments')
          .upload(path, pendingAttachmentFile, { upsert: true });
        if (uploadError) throw uploadError;

        const { error: attachError } = await supabase
          .from('revenue_invoicing')
          .update({ attachment_url: path })
          .eq('id', revenueId);
        if (attachError) throw attachError;
      }

      setShowForm(false);
      setEditingRevenueId(undefined);
      setPendingAttachmentFile(null);
      fetchData();
      setFormData(blankFormData);
    } catch (error: any) {
      toast.error(error.message);
    }
  };

  const handleEditRevenue = (id: string) => {
    const rev = revenues.find((r) => r.id === id);
    if (!rev) return;

    setEditingRevenueId(id);
    setFormData({
      revenue_type: rev.revenue_type,
      invoice_number: rev.invoice_number || '',
      revenue_date: rev.revenue_date,
      apartment_id: rev.apartment_id,
      booking_id: rev.booking_id,
      invoice_item_id: rev.invoice_item_id,
      total_services: rev.total_services,
      commission_percentage: isDirectItemId(rev.invoice_item_id) ? 100 : rev.commission_percentage,
      vat: rev.vat || 0,
      issued: rev.issued,
      attachment_url: rev.attachment_url || '',
    });
    setPendingAttachmentFile(null);
    setShowForm(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this revenue entry?')) return;

    try {
      const { error } = await supabase
        .from('revenue_invoicing')
        .delete()
        .eq('id', id);

      if (error) throw error;
      toast.success('Entry deleted');
      fetchData();
    } catch (error: any) {
      toast.error(error.message);
    }
  };

  const handleViewAttachment = async (path: string) => {
    try {
      const { data, error } = await supabase.storage
        .from('revenue-attachments')
        .createSignedUrl(path, 60);
      if (error) throw error;
      if (data?.signedUrl) window.open(data.signedUrl, '_blank');
    } catch (error: any) {
      toast.error(error.message || 'Failed to open attachment');
    }
  };

  const handleRemoveFormAttachment = async () => {
    if (!editingRevenueId || !formData.attachment_url) return;
    if (!confirm('Remove this attachment?')) return;
    try {
      await supabase.storage.from('revenue-attachments').remove([formData.attachment_url]);
      const { error } = await supabase
        .from('revenue_invoicing')
        .update({ attachment_url: null })
        .eq('id', editingRevenueId);
      if (error) throw error;

      setFormData((prev) => ({ ...prev, attachment_url: '' }));
      toast.success('Attachment removed');
    } catch (error: any) {
      toast.error(error.message || 'Failed to remove attachment');
    }
  };

  const getBookingDisplay = (booking: any) => {
    return `${booking.guest_name} - ${formatDate(booking.check_in_date)} - ${booking.booking_ref}`;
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

  const filteredRevenues = revenues.filter((rev) => {
    if (apartments.length > 0 && !apartmentFilterIds.has(rev.apartment_id)) return false;
    if (listFilters.revenue_type && rev.revenue_type !== listFilters.revenue_type) return false;
    if (listFilters.status === 'issued' && !rev.issued) return false;
    if (listFilters.status === 'draft' && rev.issued) return false;
    if (listFilters.dateFrom && rev.revenue_date < listFilters.dateFrom) return false;
    if (listFilters.dateTo && rev.revenue_date > listFilters.dateTo) return false;
    if (listFilters.search) {
      const q = listFilters.search.toLowerCase();
      const matches =
        rev.booking?.guest_name?.toLowerCase().includes(q) ||
        (rev.invoice_number || '').toLowerCase().includes(q);
      if (!matches) return false;
    }
    return true;
  });

  const handleExport = () => {
    exportToExcel('revenue', sortedRevenues, [
      { header: 'Type', value: (r) => r.revenue_type },
      { header: 'Invoice #', value: (r) => r.invoice_number },
      { header: 'Date', value: (r) => r.revenue_date },
      { header: 'Guest Name', value: (r) => r.booking?.guest_name },
      { header: 'Booking Ref', value: (r) => r.booking?.booking_ref },
      { header: 'Apartment', value: (r) => r.apartment?.name },
      { header: 'Item', value: (r) => r.item?.name },
      { header: 'Services €', value: (r) => r.total_services },
      { header: 'Commission %', value: (r) => r.commission_percentage },
      { header: 'Amount €', value: (r) => r.amount },
      { header: 'VAT €', value: (r) => r.vat },
      { header: 'Amount with VAT €', value: (r) => r.amount_with_vat },
      { header: 'Status', value: (r) => (r.issued ? 'Issued' : 'Draft') },
      { header: 'Has Attachment', value: (r) => (r.attachment_url ? 'Yes' : 'No') },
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

  const getSortValue = (rev: any, column: SortColumn) => {
    switch (column) {
      case 'revenue_type':
        return rev.revenue_type || '';
      case 'invoice_number':
        return rev.invoice_number || '';
      case 'revenue_date':
        return rev.revenue_date || '';
      case 'guest_name':
        return rev.booking?.guest_name?.toLowerCase() || '';
      case 'apartment':
        return rev.apartment?.name?.toLowerCase() || '';
      case 'item':
        return rev.item?.name?.toLowerCase() || '';
      case 'total_services':
        return rev.total_services || 0;
      case 'commission_percentage':
        return rev.commission_percentage || 0;
      case 'amount':
        return rev.amount || 0;
      case 'amount_with_vat':
        return rev.amount_with_vat || 0;
      case 'status':
        return rev.issued ? 1 : 0;
      default:
        return '';
    }
  };

  const sortedRevenues = sortColumn
    ? [...filteredRevenues].sort((a, b) => {
        const cmp = compareSortValues(getSortValue(a, sortColumn), getSortValue(b, sortColumn));
        return sortDirection === 'asc' ? cmp : -cmp;
      })
    : filteredRevenues;

  // Mirrors revenue_invoicing's generated amount/amount_with_vat columns so
  // the form previews the total before it's saved.
  const commissionAmount = round2(formData.total_services * (formData.commission_percentage / 100));
  const totalAmount = round2(commissionAmount + (formData.vat || 0));

  // Commission needs the Total Services / Commission % split to compute its
  // amount. Cleaning&Laundry and Other aren't a percentage of anything - the
  // person just knows the subtotal, so let them type it directly instead
  // (stored as total_services with commission_percentage pinned to 100, so
  // the generated `amount` column comes out equal to what they typed).
  const selectedInvoiceItemName = invoiceItems.find((i) => i.id === formData.invoice_item_id)?.name;
  const isDirectSubtotalItem =
    selectedInvoiceItemName === 'Cleaning&Laundry' || selectedInvoiceItemName === 'Other';

  // Suggested IVA (21%, Spain's general rate) on the subtotal - only
  // proposed for Invoice entries, a Collection has no VAT to declare.
  const proposeVat = (
    total_services: number,
    commission_percentage: number,
    revenue_type: 'INVOICE' | 'COLLECTION'
  ) => {
    if (revenue_type !== 'INVOICE') return 0;
    const subtotal = round2(total_services * (commission_percentage / 100));
    return round2(subtotal * 0.21);
  };

  const SortableHeader: React.FC<{
    column: SortColumn;
    children: React.ReactNode;
    align?: 'left' | 'right' | 'center';
  }> = ({ column, children, align = 'left' }) => (
    <th
      className={`cursor-pointer select-none hover:bg-gray-200 ${
        align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : ''
      }`}
      onClick={() => handleSort(column)}
    >
      <span
        className={`inline-flex items-center gap-1 ${align === 'center' ? 'justify-center' : ''}`}
      >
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
          <h1 className="text-3xl font-bold text-gray-900">Revenue & Invoicing</h1>
          <p className="text-gray-600 mt-1">Manage income from bookings</p>
        </div>
        <div className="flex items-center gap-2">
          {userRole === 'admin' && (
            <button onClick={handleExport} className="btn-secondary flex items-center gap-2">
              <FileSpreadsheet size={18} />
              Export
            </button>
          )}
          {/* Restricted users: Revenue & Invoicing is read-only. */}
          {!restricted && (
            <button
              onClick={() => {
                setEditingRevenueId(undefined);
                setFormData(blankFormData);
                setPendingAttachmentFile(null);
                setShowForm((prev) => !prev);
              }}
              className="btn-primary flex items-center gap-2"
            >
              <Plus size={18} />
              New Entry
            </button>
          )}
        </div>
      </div>

      {showForm && (
        <div className="card">
          <h2 className="text-xl font-bold mb-4">
            {editingRevenueId ? 'Edit Revenue Entry' : 'Add Revenue Entry'}
          </h2>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="label">Revenue Type *</label>
                <select
                  value={formData.revenue_type}
                  onChange={(e) => {
                    const revenue_type = e.target.value as 'INVOICE' | 'COLLECTION';
                    setFormData((prev) => ({
                      ...prev,
                      revenue_type,
                      vat: proposeVat(prev.total_services, prev.commission_percentage, revenue_type),
                    }));
                  }}
                  className="select"
                >
                  <option value="INVOICE">Invoice</option>
                  <option value="COLLECTION">Collection</option>
                </select>
              </div>
              <div>
                <label className="label">Date *</label>
                <input
                  type="date"
                  value={formData.revenue_date}
                  onChange={(e) =>
                    setFormData({ ...formData, revenue_date: e.target.value })
                  }
                  className="input"
                  required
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
                  placeholder="e.g., 12 or C3"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="label">Apartment *</label>
                <select
                  value={formData.apartment_id}
                  onChange={(e) => {
                    const apt = apartments.find((a) => a.id === e.target.value);
                    setFormData((prev) => {
                      // An existing entry keeps the % it was saved with, so a
                      // later change to the apartment's % in Inventory never
                      // rewrites old invoices.
                      const commission_percentage = isDirectItemId(prev.invoice_item_id)
                        ? 100
                        : editingRevenueId
                        ? prev.commission_percentage
                        : apt?.commission_percentage ?? prev.commission_percentage;
                      return {
                        ...prev,
                        apartment_id: e.target.value,
                        commission_percentage,
                        vat: proposeVat(prev.total_services, commission_percentage, prev.revenue_type),
                      };
                    });
                  }}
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
                <label className="label">Booking *</label>
                <select
                  value={formData.booking_id}
                  onChange={(e) => {
                    const booking = bookings.find((b) => b.id === e.target.value);
                    const apt = booking
                      ? apartments.find((a) => a.id === booking.apartment_id)
                      : undefined;
                    setFormData((prev) => {
                      const apartment_id = booking ? booking.apartment_id : prev.apartment_id;
                      const commission_percentage = isDirectItemId(prev.invoice_item_id)
                        ? 100
                        : editingRevenueId
                        ? prev.commission_percentage
                        : apt?.commission_percentage ?? prev.commission_percentage;
                      const total_services = booking
                        ? round2(booking.guest_total_amount ?? 0)
                        : prev.total_services;
                      return {
                        ...prev,
                        booking_id: e.target.value,
                        apartment_id,
                        commission_percentage,
                        total_services,
                        vat: proposeVat(total_services, commission_percentage, prev.revenue_type),
                      };
                    });
                  }}
                  className="select"
                  required
                >
                  <option value="">Select Booking</option>
                  {bookings
                    .filter(
                      (b) =>
                        (!formData.apartment_id || b.apartment_id === formData.apartment_id) &&
                        ((b.status !== 'FINISHED' && b.status !== 'CANCELLED') ||
                          b.id === formData.booking_id)
                    )
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {getBookingDisplay(b)}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-6 gap-4">
              <div>
                <label className="label">Invoice Item *</label>
                <select
                  value={formData.invoice_item_id}
                  onChange={(e) => {
                    const itemName = invoiceItems.find((i) => i.id === e.target.value)?.name;
                    const goingDirect = itemName === 'Cleaning&Laundry' || itemName === 'Other';
                    setFormData((prev) => {
                      // Keep the displayed subtotal truthful the instant the
                      // item type changes, before the person retypes anything:
                      // pin 100% going into direct-entry mode, restore the
                      // apartment's real commission % coming back out of it.
                      const apt = apartments.find((a) => a.id === prev.apartment_id);
                      const commission_percentage = goingDirect
                        ? 100
                        : apt?.commission_percentage ?? prev.commission_percentage;
                      return {
                        ...prev,
                        invoice_item_id: e.target.value,
                        commission_percentage,
                        vat: proposeVat(prev.total_services, commission_percentage, prev.revenue_type),
                      };
                    });
                  }}
                  className="select"
                  required
                >
                  <option value="">Select Item</option>
                  {invoiceItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </div>
              {isDirectSubtotalItem ? (
                <div>
                  <label className="label">Subtotal €</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    value={formData.total_services}
                    onChange={(e) => {
                      const total_services = parseFloat(e.target.value) || 0;
                      setFormData((prev) => ({
                        ...prev,
                        total_services,
                        commission_percentage: 100,
                        vat: proposeVat(total_services, 100, prev.revenue_type),
                      }));
                    }}
                    onFocus={(e) => e.target.select()}
                    className="input"
                    step="0.01"
                  />
                </div>
              ) : (
                <>
                  <div>
                    <label className="label">Total Services €</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      value={formData.total_services}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          total_services: parseFloat(e.target.value) || 0,
                        })
                      }
                      onFocus={(e) => e.target.select()}
                      className="input"
                      step="0.01"
                    />
                  </div>
                  <div>
                    <label className="label">Commission %</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      value={formData.commission_percentage}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          commission_percentage: parseFloat(e.target.value) || 0,
                        })
                      }
                      onFocus={(e) => e.target.select()}
                      className="input"
                      step="0.01"
                    />
                  </div>
                  <div>
                    <label className="label whitespace-nowrap">Subtotal € (calculated)</label>
                    <input
                      type="number"
                      value={commissionAmount}
                      disabled
                      className="input bg-gray-100 font-semibold"
                      step="0.01"
                    />
                  </div>
                </>
              )}
              <div>
                <label className="label">VAT €</label>
                <input
                  type="number"
                  inputMode="decimal"
                  value={formData.vat}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      vat: parseFloat(e.target.value) || 0,
                    })
                  }
                  onFocus={(e) => e.target.select()}
                  className="input"
                  step="0.01"
                />
              </div>
              <div>
                <label className="label whitespace-nowrap">Total € (calculated)</label>
                <input
                  type="number"
                  value={totalAmount}
                  disabled
                  className="input bg-gray-100 font-semibold"
                  step="0.01"
                />
              </div>
            </div>

            <div>
              <Switch
                checked={formData.issued}
                onChange={(checked) => setFormData({ ...formData, issued: checked })}
              >
                <span className="text-sm font-medium text-gray-700">Issued</span>
              </Switch>
            </div>

            {formData.revenue_type === 'INVOICE' && (
              <div>
                <label className="label">Invoice Attachment</label>
                <input
                  type="file"
                  accept="application/pdf,image/*"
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
            )}

            <div className="flex gap-3">
              <button
                type="submit"
                className="btn-primary"
              >
                {editingRevenueId ? 'Update Entry' : 'Create Entry'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setEditingRevenueId(undefined);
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
          <div className="card">
            <div className="mb-3">
              <label className="text-xs text-gray-500 block mb-1.5">Apartment</label>
              <ApartmentChipFilter
                apartments={apartments}
                selectedIds={apartmentFilterIds}
                onToggle={toggleApartmentFilter}
                colorMap={apartmentColorMap}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3 items-start">
              <select
                value={listFilters.revenue_type}
                onChange={(e) =>
                  setListFilters({ ...listFilters, revenue_type: e.target.value })
                }
                className="select"
              >
                <option value="">All Types</option>
                <option value="INVOICE">Invoice</option>
                <option value="COLLECTION">Collection</option>
              </select>
              <select
                value={listFilters.status}
                onChange={(e) => setListFilters({ ...listFilters, status: e.target.value })}
                className="select"
              >
                <option value="">All Statuses</option>
                <option value="issued">Issued</option>
                <option value="draft">Draft</option>
              </select>
              <div>
                <input
                  type="date"
                  title="Date from"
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
                title="Date to"
                value={listFilters.dateTo}
                onChange={(e) => setListFilters({ ...listFilters, dateTo: e.target.value })}
                className="input"
                />
              </div>
              <input
                type="text"
                placeholder="Search guest or invoice #..."
                value={listFilters.search}
                onChange={(e) => setListFilters({ ...listFilters, search: e.target.value })}
                className="input"
              />
            </div>
          </div>

          <div className="card">
          <div className="hidden md:block overflow-x-auto">
          <table className="table [table-layout:fixed] w-full text-xs [&_th]:text-xs [&_th]:px-2 [&_th]:py-1.5 [&_td]:text-xs [&_td]:px-2 [&_td]:py-1.5">
            <colgroup>
              <col className="w-[95px]" />
              <col className="w-[60px]" />
              <col className="w-[72px]" />
              <col className="w-[186px]" />
              <col className="w-[82px]" />
              <col className="w-[122px]" />
              <col className="w-[78px]" />
              <col className="w-[55px]" />
              <col className="w-[70px]" />
              <col className="w-[90px]" />
              <col className="w-[78px]" />
              <col className="w-[70px]" />
            </colgroup>
            <thead>
              <tr>
                <SortableHeader column="revenue_type">Type</SortableHeader>
                <SortableHeader column="invoice_number">Invoice #</SortableHeader>
                <SortableHeader column="revenue_date">Date</SortableHeader>
                <SortableHeader column="guest_name">Guest/Booking Ref</SortableHeader>
                <SortableHeader column="apartment">Apartment</SortableHeader>
                <SortableHeader column="item">Item</SortableHeader>
                <SortableHeader column="total_services" align="right">Services €</SortableHeader>
                <SortableHeader column="commission_percentage" align="center">%</SortableHeader>
                <SortableHeader column="amount" align="right">Amount €</SortableHeader>
                <SortableHeader column="amount_with_vat" align="right">Amount w/ VAT €</SortableHeader>
                <SortableHeader column="status">Status</SortableHeader>
                <th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sortedRevenues.length === 0 ? (
                <tr>
                  <td colSpan={12} className="text-center py-8 text-gray-500">
                    No revenue entries
                  </td>
                </tr>
              ) : (
                sortedRevenues.map((rev) => (
                  <tr key={rev.id}>
                    <td>{rev.revenue_type}</td>
                    <td className="font-mono">{rev.invoice_number || '—'}</td>
                    <td>{formatDate(rev.revenue_date)}</td>
                    <td>
                      <div className="font-medium truncate">{rev.booking?.guest_name}</div>
                      <div className="text-gray-400 truncate">{rev.booking?.booking_ref}</div>
                    </td>
                    <td>{rev.apartment?.name}</td>
                    <td>{rev.item?.name}</td>
                    <td className="text-right">{formatCurrency(rev.total_services)}</td>
                    <td className="text-center">{rev.commission_percentage}%</td>
                    <td className="font-semibold text-right">
                      {formatCurrency(rev.amount)}
                    </td>
                    <td className="text-right">{formatCurrency(rev.amount_with_vat)}</td>
                    <td>
                      <span
                        className={`px-2 py-1 rounded text-xs font-medium uppercase ${
                          rev.issued
                            ? 'bg-green-100 text-green-800'
                            : 'bg-yellow-100 text-yellow-800'
                        }`}
                      >
                        {rev.issued ? 'Issued' : 'Draft'}
                      </span>
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className="flex gap-1 justify-end">
                        <span className="w-6 flex justify-center">
                          {rev.attachment_url && (
                            <button
                              type="button"
                              onClick={() => handleViewAttachment(rev.attachment_url)}
                              title="View attachment"
                              className="p-1 hover:bg-gray-100 rounded"
                            >
                              <Paperclip size={16} className="text-gray-600" />
                            </button>
                          )}
                        </span>
                        {!restricted && (
                          <>
                            <button
                              onClick={() => handleEditRevenue(rev.id)}
                              className="p-1 hover:bg-blue-100 rounded"
                            >
                              <Pencil size={16} className="text-blue-600" />
                            </button>
                            <button
                              onClick={() => handleDelete(rev.id)}
                              className="p-1 hover:bg-red-100 rounded"
                            >
                              <Trash2 size={16} className="text-red-600" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          </div>

          {/* Mobile cards */}
          <div className="md:hidden space-y-3">
            {sortedRevenues.length === 0 ? (
              <p className="text-center py-8 text-gray-500">No revenue entries</p>
            ) : (
              sortedRevenues.map((rev) => (
                <div key={rev.id} className="border border-gray-200 rounded-2xl p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-medium">{rev.revenue_type}</div>
                      <div className="text-gray-400 text-xs font-mono">
                        {rev.invoice_number || '—'}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 px-2 py-1 rounded text-xs font-medium uppercase ${
                        rev.issued
                          ? 'bg-green-100 text-green-800'
                          : 'bg-yellow-100 text-yellow-800'
                      }`}
                    >
                      {rev.issued ? 'Issued' : 'Draft'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm mt-3 pt-3 border-t border-gray-100">
                    <div>
                      <div className="text-xs text-gray-500">Date</div>
                      <div className="font-medium">{formatDate(rev.revenue_date)}</div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-500">Apartment</div>
                      <div className="font-medium">{rev.apartment?.name}</div>
                    </div>
                    <div className="col-span-full">
                      <div className="text-xs text-gray-500">Guest/Booking Ref</div>
                      <div className="font-medium">{rev.booking?.guest_name}</div>
                      <div className="text-gray-400 text-xs">{rev.booking?.booking_ref}</div>
                    </div>
                    <div className="col-span-full">
                      <div className="text-xs text-gray-500">Item</div>
                      <div className="font-medium">{rev.item?.name}</div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-500">Services €</div>
                      <div className="font-medium">{formatCurrency(rev.total_services)}</div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-500">%</div>
                      <div className="font-medium">{rev.commission_percentage}%</div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-500">Amount €</div>
                      <div className="font-semibold">{formatCurrency(rev.amount)}</div>
                    </div>
                    <div>
                      <div className="text-xs text-gray-500">Amount w/ VAT €</div>
                      <div className="font-medium">{formatCurrency(rev.amount_with_vat)}</div>
                    </div>
                  </div>

                  <div className="flex justify-end gap-1 mt-3 pt-3 border-t border-gray-100">
                    {rev.attachment_url && (
                      <button
                        type="button"
                        onClick={() => handleViewAttachment(rev.attachment_url)}
                        title="View attachment"
                        className="p-1.5 hover:bg-gray-100 rounded"
                      >
                        <Paperclip size={18} className="text-gray-600" />
                      </button>
                    )}
                    {!restricted && (
                      <>
                        <button
                          onClick={() => handleEditRevenue(rev.id)}
                          className="p-1.5 hover:bg-blue-100 rounded"
                        >
                          <Pencil size={18} className="text-blue-600" />
                        </button>
                        <button
                          onClick={() => handleDelete(rev.id)}
                          className="p-1.5 hover:bg-red-100 rounded"
                        >
                          <Trash2 size={18} className="text-red-600" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
          </div>
        </>
      )}
    </div>
  );
}
