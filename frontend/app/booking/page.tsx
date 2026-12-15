import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import ManualBookingForm from "@/components/ManualBookingForm";
import styles from "./page.module.css";

export default function BookingPage() {
  return (
    <>
      <Navbar />
      <div className="page-wrapper">
        <section className={styles.header}>
          <div className="container">
            <h1 className={styles.title}>Dine <span className={styles.gold}>With Us</span></h1>
            <p className={styles.subtitle}>Table booking is available only when you arrive at the restaurant.</p>
          </div>
        </section>
        <section className="section">
          <div className="container">
            <div className={`${styles.formWrap} ${styles.manualWrap}`}>
              <div className={styles.formCard}>
                <h2>Ready to sit down?</h2>
                <p>Ask the manager for a free table, then scan the QR code at that table to book it and start your visit.</p>
                <p>We do not accept advance table bookings.</p>
                <ManualBookingForm />
              </div>
            </div>
          </div>
        </section>
      </div>
      <Footer />
    </>
  );
}
