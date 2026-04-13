import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ServiceType, ContributionMethod, ContributionSource } from "@/generated/prisma/client";

// Secret to protect the endpoint — set REFRESH_SECRET in Railway env
const REFRESH_SECRET = process.env.REFRESH_SECRET || "mc-demo-refresh-2026";

// ─── Helpers ──────────────────────────────────────────────

function daysAgo(n: number): Date {
  return new Date(Date.now() - n * 24 * 60 * 60 * 1000);
}

function randomBetween(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function sundayWeeksAgo(n: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - d.getDay() - (n - 1) * 7);
  d.setHours(0, 0, 0, 0);
  return d;
}

function growingCount(base: number, week: number, growthPerWeek: number): number {
  const growth = (12 - week) * growthPerWeek;
  const maxJitter = Math.max(0, Math.floor(growthPerWeek * 0.4));
  const jitter = maxJitter > 0 ? randomBetween(0, maxJitter) : 0;
  return Math.max(1, Math.round(base + growth + jitter));
}

// ─── Check if data is stale ──────────────────────────────

async function isDataStale(): Promise<boolean> {
  const church = await prisma.church.findUnique({ where: { slug: "crossroads-church" } });
  if (!church) return false;

  // Find the most recent service summary
  const latest = await prisma.serviceSummary.findFirst({
    where: { churchId: church.id },
    orderBy: { serviceDate: "desc" },
    select: { serviceDate: true },
  });

  if (!latest) return true;

  // If the latest service is more than 8 days old, data is stale
  const daysSinceLatest = (Date.now() - new Date(latest.serviceDate).getTime()) / (1000 * 60 * 60 * 24);
  return daysSinceLatest > 8;
}

// ─── Refresh logic ────────────────────────────────────────

async function refreshData(): Promise<string> {
  const church = await prisma.church.findUnique({ where: { slug: "crossroads-church" } });
  if (!church) return "Church not found";

  const campuses = await prisma.campus.findMany({ where: { churchId: church.id } });
  const downtown = campuses.find((c) => c.name === "Downtown");
  const westside = campuses.find((c) => c.name === "Westside");
  const north = campuses.find((c) => c.name === "North Campus");
  const online = campuses.find((c) => c.name === "Online");

  if (!downtown || !westside || !north || !online) return "Missing campuses";

  const members = await prisma.member.findMany({
    where: { churchId: church.id },
    select: { id: true, firstName: true, lastName: true, primaryCampusId: true },
  });
  const m = (first: string, last: string) => {
    const found = members.find((mb) => mb.firstName === first && mb.lastName === last);
    if (!found) throw new Error(`Member not found: ${first} ${last}`);
    return found;
  };

  // Delete old attendance + giving
  const [deletedS, deletedC] = await Promise.all([
    prisma.serviceSummary.deleteMany({ where: { churchId: church.id } }),
    prisma.contribution.deleteMany({ where: { churchId: church.id } }),
  ]);

  // ── Service Summaries (12 weeks × 4 campuses) ──────────

  const serviceSummaries = [];
  for (let week = 1; week <= 12; week++) {
    const serviceDate = sundayWeeksAgo(week);

    serviceSummaries.push({
      churchId: church.id, campusId: downtown.id, serviceDate, serviceTime: "10:00 AM",
      serviceType: ServiceType.WEEKEND,
      adultCount: growingCount(410, week, 7), childCount: growingCount(148, week, 4),
      onlineCount: 0, volunteerCount: growingCount(48, week, 1.5),
      firstTimeCount: growingCount(4, week, 0.5), totalCount: 0,
    });

    serviceSummaries.push({
      churchId: church.id, campusId: westside.id, serviceDate, serviceTime: "9:00 AM",
      serviceType: ServiceType.WEEKEND,
      adultCount: growingCount(255, week, 6), childCount: growingCount(88, week, 3),
      onlineCount: 0, volunteerCount: growingCount(32, week, 1.2),
      firstTimeCount: growingCount(3, week, 0.4), totalCount: 0,
    });

    serviceSummaries.push({
      churchId: church.id, campusId: north.id, serviceDate, serviceTime: "10:00 AM",
      serviceType: ServiceType.WEEKEND,
      adultCount: growingCount(115, week, 4), childCount: growingCount(36, week, 2),
      onlineCount: 0, volunteerCount: growingCount(16, week, 0.8),
      firstTimeCount: growingCount(2, week, 0.3), totalCount: 0,
    });

    serviceSummaries.push({
      churchId: church.id, campusId: online.id, serviceDate, serviceTime: "10:00 AM Live",
      serviceType: ServiceType.ONLINE,
      adultCount: 0, childCount: 0, onlineCount: growingCount(690, week, 10),
      volunteerCount: growingCount(10, week, 0.5), firstTimeCount: growingCount(6, week, 1),
      totalCount: 0,
    });
  }

  for (const s of serviceSummaries) {
    s.totalCount = s.adultCount + s.childCount + s.onlineCount;
  }

  await prisma.serviceSummary.createMany({ data: serviceSummaries });

  // ── Contributions ──────────────────────────────────────

  const contributionData: Parameters<typeof prisma.contribution.createMany>[0]["data"] = [];

  const regularGivers = [
    m("David", "Thompson"), m("Lisa", "Thompson"), m("Sarah", "Kim"),
    m("Carlos", "Martinez"), m("Angela", "Williams"), m("Maria", "Martinez"),
    m("James", "Robinson"), m("Daniel", "Garcia"), m("Marcus", "Williams"),
  ];
  const giverBases = [425, 300, 350, 500, 275, 225, 280, 200, 325];

  for (let gi = 0; gi < regularGivers.length; gi++) {
    const giver = regularGivers[gi];
    const giverBase = giverBases[gi % giverBases.length];
    for (let monthOffset = 0; monthOffset < 3; monthOffset++) {
      const growthMultiplier = 1 + (2 - monthOffset) * 0.06;
      for (let weekInMonth = 0; weekInMonth < 4; weekInMonth++) {
        const d = new Date();
        d.setMonth(d.getMonth() - monthOffset);
        d.setDate(7 + weekInMonth * 7);
        if (d > new Date()) continue;
        const jitter = 1 + (randomBetween(0, 5) / 100);
        contributionData.push({
          churchId: church.id, campusId: giver.primaryCampusId, memberId: giver.id,
          amount: Math.round(giverBase * jitter * growthMultiplier),
          fund: "General", method: ContributionMethod.ONLINE,
          source: ContributionSource.PUSHPAY, isRecurring: true, transactionDate: d,
        });
      }
    }
  }

  // This week giving
  const thisWeekGivers = [
    { member: m("David", "Thompson"), amount: 475 },
    { member: m("Lisa", "Thompson"), amount: 300 },
    { member: m("Sarah", "Kim"), amount: 375 },
    { member: m("Carlos", "Martinez"), amount: 550 },
    { member: m("Angela", "Williams"), amount: 350 },
    { member: m("James", "Robinson"), amount: 300 },
    { member: m("Daniel", "Garcia"), amount: 225 },
    { member: m("Maria", "Martinez"), amount: 250 },
    { member: m("Marcus", "Williams"), amount: 350 },
    { member: m("Rachel", "Davis"), amount: 175 },
    { member: m("Chris", "Patterson"), amount: 100 },
    { member: m("Natalie", "Chen"), amount: 125 },
    { member: m("Sophia", "Garcia"), amount: 200 },
    { member: m("Brandon", "Scott"), amount: 150 },
  ];

  for (const g of thisWeekGivers) {
    contributionData.push({
      churchId: church.id, campusId: g.member.primaryCampusId, memberId: g.member.id,
      amount: g.amount, fund: "General", method: ContributionMethod.ONLINE,
      source: ContributionSource.PUSHPAY, isRecurring: true, transactionDate: daysAgo(0),
    });
  }

  await prisma.contribution.createMany({ data: contributionData });

  // ── Refresh visitor dates ──────────────────────────────

  const visitors = await prisma.member.findMany({
    where: { churchId: church.id, membershipStatus: "VISITOR" },
    select: { id: true },
  });

  const dateOptions = [daysAgo(0), daysAgo(1), daysAgo(0), daysAgo(2), daysAgo(0), daysAgo(1), daysAgo(0)];
  for (let i = 0; i < visitors.length; i++) {
    const date = dateOptions[i % dateOptions.length];
    await prisma.member.update({
      where: { id: visitors[i].id },
      data: { createdAt: date, lastActivityAt: date },
    });
  }

  const thisWeek = serviceSummaries.filter((s) => sundayWeeksAgo(1).getTime() === s.serviceDate.getTime());
  const thisTotal = thisWeek.reduce((sum, s) => sum + s.totalCount, 0);

  return `Refreshed: ${serviceSummaries.length} services (this week: ${thisTotal}), ${contributionData.length} contributions, ${visitors.length} visitors`;
}

// ─── GET: Check staleness (called on app startup) ────────

export async function GET() {
  try {
    const stale = await isDataStale();
    if (stale) {
      const result = await refreshData();
      return NextResponse.json({ refreshed: true, result });
    }
    return NextResponse.json({ refreshed: false, message: "Data is fresh" });
  } catch (err) {
    console.error("Auto-refresh error:", err);
    return NextResponse.json({ error: "Refresh failed" }, { status: 500 });
  }
}

// ─── POST: Manual/cron trigger (requires secret) ─────────

export async function POST(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  const body = await request.json().catch(() => ({}));
  const secret = authHeader?.replace("Bearer ", "") || (body as Record<string, string>).secret;

  if (secret !== REFRESH_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await refreshData();
    return NextResponse.json({ refreshed: true, result });
  } catch (err) {
    console.error("Manual refresh error:", err);
    return NextResponse.json({ error: "Refresh failed" }, { status: 500 });
  }
}
