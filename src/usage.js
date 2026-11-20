import { CODEBUDDY_GLOBAL } from "./config.js";
import { getValidAccessToken } from "./oauth.js";

// Chuyển đổi giá trị dung lượng sang dạng số thực
function parseQuotaNumber(precise, plain) {
  const n = Number(precise ?? plain);
  return Number.isFinite(n) ? n : 0;
}

// Xác định chu kỳ làm mới gói cước theo ngày
function getCadenceLabel(acc) {
  const start = acc.CycleStartTime ? new Date(acc.CycleStartTime).getTime() : 0;
  const end = acc.CycleEndTime ? new Date(acc.CycleEndTime).getTime() : 0;
  if (start && end) {
    const days = (end - start) / 86400000;
    if (days <= 1.5) return "Hàng ngày";
    if (days <= 10) return "Hàng tuần";
  }
  return "Hàng tháng";
}

// Tra cứu hạn mức và tài nguyên gói cước tài khoản CodeBuddy Global
export async function fetchCodeBuddyUsage() {
  const token = await getValidAccessToken();
  if (!token) {
    return { success: false, message: "Chưa đăng nhập tài khoản CodeBuddy" };
  }

  const config = CODEBUDDY_GLOBAL;
  try {
    const response = await fetch(config.usageUrl, {
      method: "POST",
      headers: {
        ...config.headers,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: "{}"
    });

    if (response.status === 401 || response.status === 403) {
      return { success: false, message: "Token xác thực đã hết hạn hoặc không hợp lệ" };
    }
    if (!response.ok) {
      return { success: false, message: `Lỗi API quota (${response.status})` };
    }

    const json = await response.json();
    if (json?.code !== 0) {
      return { success: false, message: json?.msg || "Lỗi kiểm tra hạn mức gói cước" };
    }

    const data = json?.data?.Response?.Data || {};
    const accounts = Array.isArray(data.Accounts) ? data.Accounts : [];
    if (accounts.length === 0) {
      return {
        success: true,
        plan: "CodeBuddy Free",
        quotas: [],
        message: "Không tìm thấy gói tài nguyên"
      };
    }

    const REFILL_GAP_MS = 2 * 24 * 60 * 60 * 1000;
    const isRefill = (acc) => {
      const ce = acc.CycleEndTime ? new Date(acc.CycleEndTime).getTime() : 0;
      const de = Number(acc.DeductionEndTime);
      return Number.isFinite(ce) && Number.isFinite(de) && de - ce > REFILL_GAP_MS;
    };

    const quotas = accounts.map((acc, index) => {
      const refill = isRefill(acc);
      const name =
        acc.PackageName ||
        acc.SubProductName ||
        (refill ? `Gói ${getCadenceLabel(acc)}` : `Gói quà tặng ${index + 1}`);
      const used = refill
        ? parseQuotaNumber(acc.CycleCapacityUsedPrecise, acc.CycleCapacityUsed)
        : parseQuotaNumber(acc.CapacityUsedPrecise, acc.CapacityUsed);
      const total = refill
        ? parseQuotaNumber(acc.CycleCapacitySizePrecise, acc.CycleCapacitySize)
        : parseQuotaNumber(acc.CapacitySizePrecise, acc.CapacitySize);

      return {
        name,
        used,
        total,
        remaining: Math.max(0, total - used),
        percentage: total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0,
        resetAt: acc.CycleEndTime || null,
        expiresAt: acc.DeductionEndTime
          ? new Date(Number(acc.DeductionEndTime)).toISOString()
          : null,
        recurring: refill
      };
    });

    const basePkg = accounts[0] || {};
    const plan = basePkg.PackageName || basePkg.SubProductName || "CodeBuddy";

    return {
      success: true,
      plan,
      quotas
    };
  } catch (error) {
    return { success: false, message: `Lỗi kết nối kiểm tra tài nguyên: ${error.message}` };
  }
}
