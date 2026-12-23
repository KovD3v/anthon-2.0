import { Barlow_Condensed } from "next/font/google";

/**
 * Preloads the heading weight on the routes that import it. The root layout
 * already declares the face; without the preload, first-screen headings paint
 * in the wider fallback font and can lose a line when the real one arrives.
 */
export const displayExtrabold = Barlow_Condensed({
  variable: "--font-display-preload",
  subsets: ["latin"],
  weight: "800",
});
