import type { Config } from "tailwindcss";

export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "#FAF9F6",
        surface: "#FFFFFF",
        muted: "#F3F2EE",
        line: "#E7E5DF",
        ink: { DEFAULT: "#1C1C1A", soft: "#57564F", faint: "#8B8A83" },
        forest: { DEFAULT: "#1F4D3A", 50: "#EEF4F0", 100: "#DCE9E1", 600: "#24563F", 700: "#1F4D3A", 800: "#183D2E" },
      },
      fontFamily: {
        sans: ["-apple-system", "BlinkMacSystemFont", '"Segoe UI"', "Inter", "Roboto", '"Helvetica Neue"', "Arial", "sans-serif"],
        mono: ['"SF Mono"', "ui-monospace", "Menlo", "Consolas", "monospace"],
      },
      boxShadow: { card: "0 1px 2px rgba(28,28,26,0.04)", pop: "0 4px 16px rgba(28,28,26,0.08)" },
      fontSize: { "2xs": ["11px", "16px"] },
    },
  },
  plugins: [],
} satisfies Config;
