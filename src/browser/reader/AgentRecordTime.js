// Synced from redom AgentRecordTime.ts by scripts/sync-page-reader.mjs.
const compact = (text, max) => text.replace(/\s+/g, " ").trim().slice(0, max);
/**
 * Extract display-time candidates without assigning chronology. Relative and
 * abbreviated dates are deliberately preserved as rendered: the model can
 * compare them with the user task's locale and reference time, while callers
 * can still tell which record supplied the evidence.
 */
export const displayedTimeLabels = (text) => {
    const candidates = text.match(/(?:(?:回复于|发表于|发布于|创建于|更新于)\s*)?(?:刚刚|今天|昨天|前天|\d{1,4}\s*(?:秒|分钟|小时|天|周|个月|年)前|\d{1,4}[./-]\d{1,2}(?:[./-]\d{1,2})?(?:\s+\d{1,2}:\d{2})?|\d{4}年\d{1,2}月\d{1,2}日(?:\s+\d{1,2}:\d{2})?)/g) || [];
    // Record bodies often contain dates (event dates, regulations, product
    // models). Prefer explicitly labelled metadata; if the site omits a label,
    // keep only the first rendered time candidate instead of treating body dates
    // as additional timestamps for the record.
    const labelled = candidates.filter((label) => /(?:回复于|发表于|发布于|创建于|更新于)/.test(label));
    const labels = labelled.length ? labelled : candidates.slice(0, 1);
    return [...new Set(labels.map((label) => compact(label, 40)))].slice(0, 4);
};
