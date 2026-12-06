/* eslint-disable react/prop-types */
import { useState } from 'react'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const formatDisplayDate = (isoDate, slotDate) => {
    if (isoDate && /^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
        const [y, m, d] = isoDate.split('-')
        return `${Number(d)} ${MONTHS[Number(m) - 1] || m} ${y}`
    }
    if (slotDate && slotDate.includes('_')) {
        const [d, m, y] = slotDate.split('_')
        return `${d} ${MONTHS[Number(m) - 1] || m} ${y}`
    }
    return isoDate || slotDate || '—'
}

const ActionConfirmationCard = ({
    pendingConfirmation,
    currencySymbol = '₹',
    onResolve,
    compact = false,
}) => {
    const [isSubmitting, setIsSubmitting] = useState(false)

    if (!pendingConfirmation || !pendingConfirmation.confirmationId) {
        return null
    }

    const { confirmationId, actionType, payload = {}, expiresAt, resultMessage } = pendingConfirmation
    const isExpiredByTime = expiresAt ? new Date(expiresAt).getTime() <= Date.now() : false
    const effectiveStatus =
        pendingConfirmation.status === 'pending' && isExpiredByTime
            ? 'expired'
            : pendingConfirmation.status || 'pending'

    const isPending = effectiveStatus === 'pending'
    const isBooking = actionType === 'booking'

    const handleDecision = async (decision) => {
        if (!isPending || isSubmitting || typeof onResolve !== 'function') return
        setIsSubmitting(true)
        try {
            await onResolve({ confirmationId, decision })
        } finally {
            setIsSubmitting(false)
        }
    }

    return (
        <div
            role='region'
            aria-label={
                isBooking
                    ? 'Appointment booking confirmation'
                    : 'Appointment cancellation confirmation'
            }
            className={`mt-2 rounded-2xl border bg-white p-3.5 shadow-sm ${
                compact ? 'w-full max-w-[92%]' : 'w-full max-w-[92%] sm:max-w-[75%]'
            } ${
                effectiveStatus === 'confirmed'
                    ? 'border-green-300 bg-green-50/40'
                    : effectiveStatus === 'failed' || effectiveStatus === 'expired'
                        ? 'border-red-200 bg-red-50/30'
                        : 'border-primary/30'
            }`}
        >
            {/* Card Title */}
            <div className='flex items-center justify-between gap-2 pb-2 border-b border-gray-100'>
                <p className='text-xs sm:text-sm font-semibold text-gray-800'>
                    {isBooking ? 'Confirm Appointment Booking' : 'Confirm Appointment Cancellation'}
                </p>
                <span
                    className={`text-[10px] font-medium px-2 py-0.5 rounded-full uppercase tracking-wide ${
                        effectiveStatus === 'confirmed'
                            ? 'bg-green-100 text-green-700'
                            : effectiveStatus === 'cancelled'
                                ? 'bg-gray-100 text-gray-600'
                                : effectiveStatus === 'expired' || effectiveStatus === 'failed'
                                    ? 'bg-red-100 text-red-700'
                                    : 'bg-[#EEF0FF] text-primary'
                    }`}
                >
                    {effectiveStatus}
                </span>
            </div>

            {/* Details Grid */}
            <div className='mt-2.5 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-xs text-gray-600'>
                <p>
                    <span className='font-medium text-gray-800'>Doctor:</span>{' '}
                    {payload.doctorName || 'Doctor'}
                </p>
                {payload.speciality && (
                    <p>
                        <span className='font-medium text-gray-800'>Speciality:</span>{' '}
                        {payload.speciality}
                    </p>
                )}
                <p>
                    <span className='font-medium text-gray-800'>Date:</span>{' '}
                    {formatDisplayDate(payload.isoDate, payload.slotDate)}
                </p>
                <p>
                    <span className='font-medium text-gray-800'>Time:</span>{' '}
                    {payload.slotTime || '—'}
                </p>
                {isBooking && payload.fees !== undefined && (
                    <p>
                        <span className='font-medium text-gray-800'>Fee:</span>{' '}
                        {currencySymbol}
                        {payload.fees}
                    </p>
                )}
                {isBooking && payload.clinicAddress && (
                    <p className='sm:col-span-2'>
                        <span className='font-medium text-gray-800'>Location:</span>{' '}
                        {payload.clinicAddress}
                    </p>
                )}
                {!isBooking && (
                    <>
                        <p>
                            <span className='font-medium text-gray-800'>Current Status:</span>{' '}
                            {payload.currentStatus || 'upcoming'}
                        </p>
                        <p>
                            <span className='font-medium text-gray-800'>Payment:</span>{' '}
                            {payload.paymentPaid ? 'Paid' : 'Unpaid'}
                        </p>
                    </>
                )}
            </div>

            {/* Status Result or Action Buttons */}
            {isPending ? (
                <div className='mt-3 pt-2.5 border-t border-gray-100 flex flex-wrap gap-2'>
                    <button
                        type='button'
                        disabled={isSubmitting}
                        onClick={() => handleDecision('confirm')}
                        className={`px-3.5 py-1.5 rounded-full text-xs font-medium text-white disabled:opacity-50 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 ${
                            isBooking
                                ? 'bg-primary hover:opacity-95'
                                : 'bg-red-600 hover:bg-red-700'
                        }`}
                    >
                        {isSubmitting
                            ? 'Processing...'
                            : isBooking
                                ? 'Confirm Booking'
                                : 'Confirm Cancellation'}
                    </button>
                    <button
                        type='button'
                        disabled={isSubmitting}
                        onClick={() => handleDecision('cancel')}
                        className='px-3.5 py-1.5 rounded-full text-xs font-medium border border-gray-300 text-gray-700 hover:bg-gray-100 disabled:opacity-50 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1'
                    >
                        {isBooking ? 'Cancel Request' : 'Keep Appointment'}
                    </button>
                </div>
            ) : (
                <p
                    aria-live='polite'
                    className={`mt-2.5 text-xs font-medium ${
                        effectiveStatus === 'confirmed'
                            ? 'text-green-700'
                            : effectiveStatus === 'cancelled'
                                ? 'text-gray-600'
                                : 'text-red-600'
                    }`}
                >
                    {resultMessage ||
                        (effectiveStatus === 'expired'
                            ? 'This confirmation request has expired. Ask Prescripto AI to prepare a new one.'
                            : effectiveStatus === 'confirmed'
                                ? isBooking
                                    ? 'Appointment booked successfully.'
                                    : 'Appointment cancelled successfully.'
                                : 'Request cancelled.')}
                </p>
            )}
        </div>
    )
}

export default ActionConfirmationCard
