/*
 * Home — Villa Campito
 * Main landing page composing all sections.
 * Design: "Sal y Sol" — Coastal Minimalism
 */

import { useEffect } from "react";
import Header from "@/components/Header";
import HeroSection from "@/components/HeroSection";
import FeaturesSection from "@/components/FeaturesSection";
import PricingSection from "@/components/PricingSection";
import GallerySection from "@/components/GallerySection";
import VideoSection from "@/components/VideoSection";
import RulesSection from "@/components/RulesSection";
import FaqSection from "@/components/FaqSection";
import BarraReservarMovil from "@/components/BarraReservarMovil";
import TourismSection from "@/components/TourismSection";
import ContactSection from "@/components/ContactSection";
import Footer from "@/components/Footer";
import WhatsAppFloat from "@/components/WhatsAppFloat";
import OfferPopup from "@/components/OfferPopup";

export default function Home() {
  // Al abrir la web con un ancla (/#reservar, /#normas…), se baja a esa sección
  // cuando ya está pintada, y otra vez cuando cargan las fotos (cambia la altura).
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!id) return;
    const ir = () => document.getElementById(id)?.scrollIntoView();
    const t1 = setTimeout(ir, 100);
    const t2 = setTimeout(ir, 700);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, []);

  return (
    <div className="min-h-screen">
      <Header />
      <main>
        <HeroSection />
        <FeaturesSection />
        <PricingSection />
        <GallerySection />
        <VideoSection />
        <RulesSection />
        <FaqSection />
        <TourismSection />
        <ContactSection />
      </main>
      <Footer />
      <BarraReservarMovil />
      <WhatsAppFloat />
      <OfferPopup />
    </div>
  );
}
