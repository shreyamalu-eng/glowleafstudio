import type { Config } from "tailwindcss";

/** Glowleaf Studio design tokens: warm cream canvas, coral "glow" accent, soft pastel tints, near-black pills. */
export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "#F6EDE6",
        frame: "#FFFCFA",
        surface: "#FFFFFF",
        muted: "#FAF4EF",
        line: "#EEE4DC",
        ink: { DEFAULT: "#1D1A17", soft: "#5F5751", faint: "#A2988F" },
        night: { DEFAULT: "#16130F", soft: "#2A2520" },
        glow: {
          DEFAULT: "#FF6B4A", 50: "#FFF3EE", 100: "#FFE3D9", 200: "#FFC6B3", 300: "#FFA58A",
          400: "#FF8766", 500: "#FF6B4A", 600: "#F2522E", 700: "#D23F1E",
        },
        blush: "#FFE6DF", lavender: "#EEE8FF", mint: "#DFF5E9", butter: "#FFF2CF", sky: "#E1EEFF",
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans Variable"', '"Plus Jakarta Sans"', "ui-sans-serif", "system-ui", "sans-serif"],
        display: ['"Instrument Serif"', "ui-serif", "Georgia", "serif"],
        mono: ['"SF Mono"', "ui-monospace", "Menlo", "Consolas", "monospace"],
      },
      borderRadius: { "4xl": "2rem" },
      boxShadow: {
        soft: "0 1px 2px rgba(48,28,16,0.04), 0 10px 30px -16px rgba(48,28,16,0.14)",
        frame: "0 30px 80px -40px rgba(120,60,30,0.35)",
        glow: "0 14px 30px -12px rgba(255,107,74,0.55)",
        night: "0 10px 24px -12px rgba(22,19,15,0.55)",
      },
      fontSize: { "2xs": ["11px", "16px"] },
    },
  },
  plugins: [],
} satisfies Config;
