'use client';

export function CouponButton() {
  return (
    <button
      type="button"
      onClick={() => {
        // Planted bug: the rejection is never handled.
        void Promise.reject(new Error('coupon service unavailable'));
      }}
    >
      Apply coupon
    </button>
  );
}
