"use client";

import { useParams } from "next/navigation";
import Link from "next/link";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import BookingForm from "@/components/BookingForm";
import styles from "../page.module.css";

export default function QRBookingPage() {
  const { qrToken } = useParams<{ qrToken: string }>();

  return (
    <>
      <Navbar />
      <div className="page-wrapper">
        <section className={styles.header}>
          <div className="container">
            <h1 className={styles.title}>
              Book <span className={styles.gold}>Your Table</span>
            </h1>
            <p className={styles.subtitle}>
              You scanned this table&apos;s QR code. Enter your name to start your visit.
            </p>
          </div>
        </section>

        <section className="section">
          <div className="container">
            <div className={styles.formWrap}>
              <div className={styles.formCard}>
                <BookingForm qrToken={qrToken} />
                <p style={{ marginTop: 20, textAlign: "center" }}>
                  QR not working? <Link href="/booking">Enter your assigned table number</Link>.
                </p>
              </div>

              <div className={styles.info}>
                <div className={styles.infoCard}>
                  <h3>QR Table Booking</h3>
                  <ol className={styles.steps}>
                    <li>
                      <span className={styles.stepNum}>1</span>
                      <div>
                        <strong>Enter Your Name</strong>
                        <p>Your table is identified by its QR code. Booking starts immediately if it is free.</p>
                      </div>
                    </li>
                    <li>
                      <span className={styles.stepNum}>2</span>
                      <div>
                        <strong>Browse & Order</strong>
                        <p>Explore our menu and add items to your cart.</p>
                      </div>
                    </li>
                    <li>
                      <span className={styles.stepNum}>3</span>
                      <div>
                        <strong>Place & Enjoy</strong>
                        <p>Place an order from your table and choose cash or demo online payment.</p>
                      </div>
                    </li>
                  </ol>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
      <Footer />
    </>
  );
}
