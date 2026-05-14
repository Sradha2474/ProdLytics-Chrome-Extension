import { NextResponse } from 'next/server';
import dbConnect, { isDbUnavailableError } from '../../../../../../backend/db/mongodb.js';
import Tracking from '../../../../../../backend/models/Tracking.js';
import { getUserIdFromRequest } from '@/lib/apiUser';
import {
    resolveTrackingMatch,
    todayDateKeyInTimezone,
    previousCalendarDateKey,
} from '@/lib/trackingRangeServer';

export async function GET(req) {
    try {
        await dbConnect();
        const userObjectId = await getUserIdFromRequest(req);
        if (!userObjectId) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const { searchParams } = new URL(req.url);
        const range = searchParams.get('range') || 'today';

        const { match, hourZone } = resolveTrackingMatch(userObjectId, range, searchParams);

        const data = await Tracking.aggregate([
            { $match: match },
            {
                $group: {
                    _id: "$category",
                    totalTime: { $sum: "$time" },
                },
            },
        ]);


        let productiveTime = 0, unproductiveTime = 0, neutralTime = 0;
        data.forEach(({ _id, totalTime }) => {
            if (_id === "productive") productiveTime = totalTime;
            else if (_id === "unproductive") unproductiveTime = totalTime;
            else neutralTime = (neutralTime || 0) + totalTime;
        });

        const totalTime = productiveTime + unproductiveTime + neutralTime;
        const denominator = productiveTime + unproductiveTime + neutralTime * 0.5;
        const score = denominator > 0 ? Math.round((productiveTime / denominator) * 100) : 0;


        const peakHourData = await Tracking.aggregate([
            { $match: { ...match, category: "productive" } },
            {
                $group: {
                    _id: { $hour: { date: "$date", timezone: hourZone } },
                    totalTime: { $sum: "$time" },
                },
            },
            { $sort: { totalTime: -1 } },
            { $limit: 1 },
        ]);
        const peakHour = peakHourData.length > 0 ? peakHourData[0]._id : null;


        const streakTz = searchParams.get("tz") || hourZone || "UTC";
        const clientDateKey = searchParams.get("dateKey");
        const todayStr = clientDateKey || todayDateKeyInTimezone(streakTz);

        const activeDaysData = await Tracking.aggregate([
            { $match: { userId: userObjectId, category: "productive" } },
            {
                $group: {
                    _id: { $dateToString: { format: "%Y-%m-%d", date: "$date", timezone: streakTz } },
                },
            },
            { $sort: { _id: -1 } },
        ]);

        const activeSet = new Set(activeDaysData.map((d) => d._id).filter(Boolean));
        const yesterdayStr = previousCalendarDateKey(todayStr);

        let streak = 0;
        const hasToday = activeSet.has(todayStr);
        const hasYesterday = Boolean(yesterdayStr && activeSet.has(yesterdayStr));

        if (hasToday || hasYesterday) {
            let checkStr = hasToday ? todayStr : yesterdayStr;
            while (checkStr && activeSet.has(checkStr)) {
                streak++;
                checkStr = previousCalendarDateKey(checkStr);
            }
        }



        // -----------------------------
        // Smart Productivity Score
        // -----------------------------
        const rangeDays =
            range === "week" || range === "lastWeek"
                ? 7
                : range === "month" || range === "lastMonth"
                  ? 30
                  : 1;

        // 30 minutes productive on a day counts as "consistent".
        const PRODUCTIVE_DAY_THRESHOLD_SECS = 30 * 60;

        const productivePct = totalTime > 0 ? (productiveTime / totalTime) * 100 : 0;
        const distractionPct = totalTime > 0 ? (unproductiveTime / totalTime) * 100 : 0;
        const distractionScore = 100 - distractionPct; // higher is better

        const productiveDaysAgg = await Tracking.aggregate([
            { $match: { ...match, category: "productive" } },
            {
                $group: {
                    _id: {
                        $dateToString: { format: "%Y-%m-%d", date: "$date", timezone: streakTz },
                    },
                    productiveSecs: { $sum: "$time" },
                },
            },
        ]);

        const productiveDays = productiveDaysAgg.filter(
            (d) => (Number(d?.productiveSecs) || 0) >= PRODUCTIVE_DAY_THRESHOLD_SECS,
        ).length;

        const consistencyPct = rangeDays > 0 ? Math.round((productiveDays / rangeDays) * 100) : 0;

        // Weighted: productive share (50%), low distraction (30%), consistency (20%)
        const smartScore = Math.round(0.5 * productivePct + 0.3 * distractionScore + 0.2 * consistencyPct);

        const topDistractingSitesAgg = await Tracking.aggregate([
            { $match: { ...match, category: "unproductive" } },
            {
                $group: {
                    _id: "$website",
                    totalTime: { $sum: "$time" },
                },
            },
            { $sort: { totalTime: -1 } },
            { $limit: 3 },
        ]);

        const topDistractingSites = topDistractingSitesAgg.map((d) => ({
            website: d?._id,
            timeSeconds: Number(d?.totalTime) || 0,
        }));

        const mostProductiveHourAgg = await Tracking.aggregate([
            { $match: { ...match, category: "productive" } },
            {
                $group: {
                    _id: { $hour: { date: "$date", timezone: hourZone } },
                    totalTime: { $sum: "$time" },
                },
            },
            { $sort: { totalTime: -1 } },
            { $limit: 1 },
        ]);

        const mostDistractedHourAgg = await Tracking.aggregate([
            { $match: { ...match, category: "unproductive" } },
            {
                $group: {
                    _id: { $hour: { date: "$date", timezone: hourZone } },
                    totalTime: { $sum: "$time" },
                },
            },
            { $sort: { totalTime: -1 } },
            { $limit: 1 },
        ]);

        const mostProductiveHour =
            mostProductiveHourAgg.length > 0 && Number.isFinite(Number(mostProductiveHourAgg[0]._id))
                ? Number(mostProductiveHourAgg[0]._id)
                : null;

        const mostDistractedHour =
            mostDistractedHourAgg.length > 0 && Number.isFinite(Number(mostDistractedHourAgg[0]._id))
                ? Number(mostDistractedHourAgg[0]._id)
                : null;

        return NextResponse.json({
            score,
            totalTime,
            productiveTime,
            unproductiveTime,
            neutralTime,
            streak,
            peakHour,
            smart: {
                smartScore,
                productivePct: Math.round(productivePct * 10) / 10,
                distractionPct: Math.round(distractionPct * 10) / 10,
                consistencyPct,
                productiveDays,
                rangeDays,
                thresholdSeconds: PRODUCTIVE_DAY_THRESHOLD_SECS,
            },
            topDistractingSites,
            mostProductiveHour,
            mostDistractedHour,
        });
    } catch (err) {
        console.error("❌ [STATS] Tracking Stats API Error:", err.message);
        console.error("❌ [STATS] Stack Trace:", err.stack);
        if (isDbUnavailableError(err)) {
            return NextResponse.json({
                score: 0,
                totalTime: 0,
                productiveTime: 0,
                unproductiveTime: 0,
                neutralTime: 0,
                streak: 0,
                peakHour: null,
                smart: {
                    smartScore: 0,
                    productivePct: 0,
                    distractionPct: 0,
                    consistencyPct: 0,
                    productiveDays: 0,
                    rangeDays: 0,
                    thresholdSeconds: 30 * 60,
                },
                topDistractingSites: [],
                mostProductiveHour: null,
                mostDistractedHour: null,
            });
        }
        return NextResponse.json({
            error: err.message,
            stack: process.env.NODE_ENV === 'development' ? err.stack : undefined
        }, { status: 500 });
    }
}
