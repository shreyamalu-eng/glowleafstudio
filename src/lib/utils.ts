import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export const cn = (...v: ClassValue[]) => twMerge(clsx(v));

export const inr = (n: number | string | null | undefined) =>
  n === null || n === undefined || n === "" ? "—" : `₹${Math.round(Number(n)).toLocaleString("en-IN")}`;

export function timeAgo(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  const abs = Math.abs(s);
  const fmt = (v: number, u: string) => `${v}${u}`;
  const out = abs < 60 ? fmt(abs, "s") : abs < 3600 ? fmt(Math.round(abs / 60), "m") : abs < 86400 ? fmt(Math.round(abs / 3600), "h") : fmt(Math.round(abs / 86400), "d");
  return s >= 0 ? `${out} ago` : `in ${out}`;
}

export const dateTime = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—";

export const isoDate = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : "—");

export function duration(from: Date | string | null, to: Date | string | null): string {
  if (!from || !to) return "—";
  const m = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
