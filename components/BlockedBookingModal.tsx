'use client';

import React, { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { BLOCKED_BOOKING_MESSAGE, onBlockedBookingPopup } from '@/lib/permissions';

// Mounted once in the protected layout; opened from anywhere through
// showBlockedBookingPopup().
export default function BlockedBookingModal() {
  const [open, setOpen] = useState(false);

  useEffect(() => onBlockedBookingPopup(() => setOpen(true)), []);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4"
      onClick={() => setOpen(false)}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-amber-100">
            <Lock size={20} className="text-amber-700" />
          </span>
          <h2 className="text-lg font-bold text-gray-900">Blocked booking</h2>
        </div>
        <p className="text-gray-700">{BLOCKED_BOOKING_MESSAGE}</p>
        <div className="flex justify-end">
          <button type="button" className="btn-primary" onClick={() => setOpen(false)} autoFocus>
            OK
          </button>
        </div>
      </div>
    </div>
  );
}
