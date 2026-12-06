/**
 * Verified Prescripto platform knowledge derived directly from the existing
 * repository README, frontend pages, and backend controllers/routes.
 *
 * No undocumented policies (such as refund windows or cancellation deadlines)
 * are invented here.
 */
export const PRESCRIPTO_KNOWLEDGE_SOURCES = [
    {
        sourceId: "doc:platform-overview",
        sourceType: "platform_doc",
        title: "About Prescripto & Platform Overview",
        metadata: { category: "Platform Overview", section: "about" },
        content: `Prescripto is a full-stack doctor appointment booking platform built on the MERN stack.
Our vision at Prescripto is to create a seamless healthcare experience for every user and bridge the gap between patients and healthcare providers so you can access care when you need it.
Why Choose Us:
- Efficiency: Streamlined appointment scheduling that fits into your busy lifestyle.
- Convenience: Access to a network of trusted healthcare professionals.
- Personalization: Tailored recommendations and reminders to help you stay on top of your health.
Prescripto provides three dedicated portals: a Patient Portal for browsing doctors and booking appointments, a Doctor Dashboard for managing incoming appointments and earnings, and an Admin Panel for adding doctors and overseeing platform activity.`,
    },
    {
        sourceId: "doc:patient-auth-profile",
        sourceType: "platform_doc",
        title: "Patient Registration, Login & Profile Management",
        metadata: { category: "Account & Profile", section: "auth" },
        content: `Patients can create an account or log in on the Login page (/login).
Registration requires a Full Name, a valid Email address, and a strong password of at least 8 characters.
Once logged in, patients receive a JWT session token stored in the browser and can access My Profile (/my-profile) to view or update their name, phone number, address, date of birth, gender, and profile image.`,
    },
    {
        sourceId: "doc:doctor-discovery",
        sourceType: "platform_doc",
        title: "Doctor Discovery & Specialities",
        metadata: { category: "Doctor Discovery", section: "specialities" },
        content: `Patients can browse all doctors on the All Doctors page (/doctors) or filter by speciality (/doctors/:speciality).
The platform lists doctors across six specialities:
1. General physician
2. Gynecologist
3. Dermatologist
4. Pediatricians
5. Neurologist
6. Gastroenterologist
Public doctor profiles display the doctor's name, degree, speciality, years of experience, biography (About), consultation fee, clinic address, and current availability status (Available or Not Available).`,
    },
    {
        sourceId: "doc:slots-and-booking",
        sourceType: "platform_doc",
        title: "Appointment Slots & Booking Workflow",
        metadata: { category: "Appointments", section: "booking" },
        content: `To book an appointment, a patient must be logged in and open a doctor's appointment page (/appointment/:docId).
Prescripto generates booking slots across a rolling 7-day window starting from today.
Standard clinic slot hours run from 10:00 AM to 9:00 PM in 30-minute intervals. For today's date, available slots start from the next hour after the current time (or 10:00 AM if earlier).
Slots that are already booked for that doctor on that date are automatically hidden.
When the patient selects a date, chooses an available time slot, and clicks "Book an appointment", the server verifies that the doctor is marked available and the slot is still open before creating the appointment.`,
    },
    {
        sourceId: "doc:my-appointments-cancellation",
        sourceType: "platform_doc",
        title: "Viewing & Cancelling Appointments",
        metadata: { category: "Appointments", section: "cancellation" },
        content: `Logged-in patients can view all their booked appointments on the My Appointments page (/my-appointments), including doctor details, clinic address, appointment date and time, payment status, completion status, and cancellation status.
Patients can cancel an appointment that has not yet been completed or cancelled by clicking "Cancel appointment" on My Appointments.
When a patient cancels an appointment, Prescripto marks the appointment as cancelled and releases the reserved time slot back to the doctor's schedule.
Note on undocumented rules: The Prescripto platform documentation does not specify a fixed cancellation deadline, cancellation fee, or refund policy timeline.`,
    },
    {
        sourceId: "doc:payments",
        sourceType: "platform_doc",
        title: "Online Appointment Payments (Razorpay & Stripe)",
        metadata: { category: "Payments", section: "checkout" },
        content: `For unpaid, active appointments on the My Appointments page (/my-appointments), patients can click "Pay Online" and choose either Stripe or Razorpay to pay the consultation fee.
- Stripe opens a hosted checkout session and redirects back to /verify to verify payment status and mark the appointment as Paid.
- Razorpay opens the Razorpay checkout modal and verifies the order status server-side before marking the appointment as Paid.
Note on undocumented rules: Specific refund rules, chargeback procedures, or failed-payment retry SLAs are not documented in Prescripto platform files.`,
    },
    {
        sourceId: "doc:roles-overview",
        sourceType: "platform_doc",
        title: "User Roles: Patient, Doctor & Admin",
        metadata: { category: "Roles & Access", section: "roles" },
        content: `Prescripto uses three separate authentication roles:
- Patient: Uses the main web portal to browse doctors, manage personal profile, book or cancel own appointments, pay online, and chat with Prescripto AI.
- Doctor: Logs into the Doctor Dashboard to view incoming appointments, mark appointments completed or cancelled, update consultation fees, clinic address, and availability, and view earnings.
- Admin: Logs into the Admin Panel to add new doctors, view all platform appointments, cancel appointments, toggle doctor availability, and view platform dashboard totals.`,
    },
    {
        sourceId: "faq:contact-and-support",
        sourceType: "faq",
        title: "Prescripto Contact Details & Support FAQ",
        metadata: { category: "FAQ & Contact", section: "contact" },
        content: `Frequently Asked Questions:
Q: Where is Prescripto's office located and how can I contact support?
A: Prescripto's office listed on the Contact page (/contact) is 54709 Willms Station, Suite 350, Washington, USA. Telephone: (415) 555-0132. Email: sanjaydev@gmail.com.
Q: Can Prescripto AI diagnose medical conditions or prescribe medicines?
A: No. Prescripto AI is a platform and appointment assistant. It cannot diagnose medical conditions, interpret test results, or prescribe treatments. Always consult a qualified doctor for medical advice.`,
    },
];
