import { NextRequest, NextResponse } from "next/server";
import path from "path";
import { acceptLeadQueued, allowPost, createDurableLeadStore, csvCell } from "../../../lib/leads";
import { validAdminCredentials } from "../../../lib/admin-auth";

// ─── Storage path ────────────────────────────────────────────
const DATA_DIR = path.join(process.cwd(), "data");
const LEADS_DIR = path.join(DATA_DIR, "leads");

// ─── Types ───────────────────────────────────────────────────
interface EmailEntry {
  id: number;
  email: string;
  name?: string;
  phone?: string;
  company?: string;
  source: string;
  date: string;
  ip: string;
}

// ─── Helpers ─────────────────────────────────────────────────
function readEmails(): EmailEntry[] {
  return durableStore.list().map((row, index) => ({
    id: index + 1,
    email: row.email,
    name: row.name || undefined,
    phone: row.phone || undefined,
    company: row.company || undefined,
    source: row.source,
    date: row.date,
    ip: "stored",
  }));
}

function getClientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

// ─── POST /api/subscribe ─────────────────────────────────────
const postHits = new Map<string, number[]>();
const globalPostHits = new Map<string, number[]>();
const adminHits = new Map<string, number[]>();
const durableStore = createDurableLeadStore(LEADS_DIR);

export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return NextResponse.json({ error: "JSON required" }, { status: 415 });
  }
  const ip = getClientIp(req);
  const now = Date.now();
  if (!allowPost("global", now, globalPostHits, 100) || !allowPost(ip, now, postHits)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  if (Number(req.headers.get("content-length")) > 8192) {
    return NextResponse.json({ error: "Request too large" }, { status: 413 });
  }
  try {
    const raw = await req.text();
    if (Buffer.byteLength(raw, "utf8") > 8192) {
      return NextResponse.json({ error: "Request too large" }, { status: 413 });
    }
    const body = JSON.parse(raw);
    const result = await acceptLeadQueued(durableStore, body);
    if (result.status === 201) {
      return NextResponse.json({ message: "Заявка принята!", saved: true }, { status: 201 });
    }
    return NextResponse.json(result.body, { status: result.status });
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
}

// ─── GET /api/subscribe  (protected admin view) ──────────────
// Usage: GET /api/subscribe  Header: Authorization: Bearer <ADMIN_TOKEN>
export async function GET(req: NextRequest) {
  const adminToken = process.env.ADMIN_TOKEN;
  const totpSecret = process.env.ADMIN_TOTP_SECRET;

  if (!adminToken || !totpSecret) {
    return NextResponse.json(
      { error: "Admin authentication is not configured" },
      { status: 503 }
    );
  }

  if (!allowPost("admin", Date.now(), adminHits)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }
  if (!validAdminCredentials(req.headers.get("authorization"), req.headers.get("x-admin-totp"), adminToken, totpSecret)) {
    return NextResponse.json({ error: "Доступ запрещён" }, { status: 401 });
  }

  try {
    const emails = readEmails();
    const { searchParams } = new URL(req.url);
    const format = searchParams.get("format");

    // CSV export
    if (format === "csv") {
      const header = "id,email,name,phone,company,source,date,ip";
      const rows = emails.map(
        (e) =>
          `${e.id},${csvCell(e.email)},${csvCell(e.name || "")},${csvCell(e.phone || "")},${csvCell(e.company || "")},${csvCell(e.source)},${csvCell(e.date)},${csvCell(e.ip)}`
      );
      const csv = [header, ...rows].join("\n");

      return new NextResponse(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="wms-leads-${new Date().toISOString().slice(0, 10)}.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }

    return NextResponse.json({
      total: emails.length,
      emails,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[subscribe] Read error:", err);
    return NextResponse.json({ error: "Ошибка чтения данных" }, { status: 500 });
  }
}
