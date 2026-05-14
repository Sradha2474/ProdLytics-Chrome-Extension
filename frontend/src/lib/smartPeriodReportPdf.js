function safeNamePart(name) {
  const s = String(name || "user")
    .split(" ")[0]
    .replace(/[^a-zA-Z0-9-_]/g, "");
  return s.slice(0, 24) || "user";
}

function formatTime(seconds) {
  const s = Number(seconds) || 0;
  if (s <= 0) return "0s";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = Math.floor(s % 60);
  let out = "";
  if (h > 0) out += `${h}h `;
  if (m > 0 || h > 0) out += `${m}m `;
  out += `${r}s`;
  return out.trim();
}

function formatHour(hour24) {
  if (hour24 == null || hour24 === "") return "—";
  const h = Number(hour24);
  if (!Number.isFinite(h)) return "—";
  const ampm = h >= 12 ? "PM" : "AM";
  const display = h % 12 || 12;
  return `${display} ${ampm}`;
}

export async function downloadSmartPeriodReportPdf({ userName, rangeLabel, metrics }) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);

  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 14;
  let y = 18;

  const now = new Date();
  const dateStr = now.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const fileDate = now.toISOString().slice(0, 10);

  doc.setFontSize(18);
  doc.setFont("helvetica", "bold");
  doc.text("ProdLytics — Productivity Report", margin, y);
  y += 8;

  doc.setFontSize(10);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(80);
  doc.text(`Generated: ${dateStr}`, margin, y);
  y += 6;
  doc.text(`User: ${String(userName || "—").trim()}`, margin, y);
  y += 6;

  doc.setTextColor(0);
  doc.setFontSize(12);
  doc.setFont("helvetica", "bold");
  doc.text(`Report: ${rangeLabel}`, margin, y);
  y += 10;

  const smart = metrics?.smart || {};

  const summaryBody = [
    ["Smart productivity score", `${smart.smartScore ?? 0}/100`],
    ["Productive %", `${smart.productivePct ?? 0}%`],
    ["Distraction %", `${smart.distractionPct ?? 0}%`],
    ["Consistency", smart.rangeDays ? `${smart.productiveDays ?? 0}/${smart.rangeDays} days` : "—"],
    ["Top distractions found", Array.isArray(metrics?.topDistractingSites) ? `${metrics.topDistractingSites.length}` : "0"],
    ["Most productive hour", formatHour(metrics?.mostProductiveHour)],
    ["Most distracted hour", formatHour(metrics?.mostDistractedHour)],
  ];

  autoTable(doc, {
    startY: y,
    head: [["Metric", "Value"]],
    body: summaryBody,
    theme: "striped",
    headStyles: { fillColor: [99, 102, 241], textColor: 255 },
    margin: { left: margin, right: margin },
    styles: { fontSize: 9, cellPadding: 2 },
  });

  y = (doc.lastAutoTable?.finalY ?? y) + 10;

  const topDistractingSites = Array.isArray(metrics?.topDistractingSites) ? metrics.topDistractingSites : [];
  if (topDistractingSites.length > 0) {
    doc.setFontSize(12);
    doc.setFont("helvetica", "bold");
    doc.text("Top distracting sites", margin, y);
    y += 4;

    const rows = topDistractingSites.map((s) => [
      String(s?.website || "—").slice(0, 36),
      formatTime(s?.timeSeconds ?? 0),
    ]);

    autoTable(doc, {
      startY: y,
      head: [["Site", "Time wasted"]],
      body: rows,
      theme: "grid",
      headStyles: { fillColor: [55, 65, 81], textColor: 255 },
      margin: { left: margin, right: margin },
      styles: { fontSize: 9, cellPadding: 1.5 },
    });

    y = (doc.lastAutoTable?.finalY ?? y) + 10;
  }

  doc.setFontSize(8);
  doc.setTextColor(120);
  const footY = Math.min(y + 6, doc.internal.pageSize.getHeight() - 8);
  doc.text(
    "ProdLytics — smart productivity score is a heuristic based on productive share, distraction share, and consistency.",
    margin,
    footY,
    { maxWidth: pageW - margin * 2 },
  );

  const fname = `prodlytics-report-${safeNamePart(userName)}-${fileDate}-${String(rangeLabel).replace(/\\s+/g, "-").slice(0, 30)}.pdf`;
  doc.save(fname);
}

