import { CODEBUDDY_GLOBAL } from "./config.js";
import { getAuth, saveAuth } from "./storage.js";

// Khởi tạo phiên OAuth và lấy đường dẫn đăng nhập cho CodeBuddy Global
export async function requestOAuthState() {
  const config = CODEBUDDY_GLOBAL;
  const response = await fetch(`${config.stateUrl}?platform=${config.platform}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": config.oauthUserAgent,
      "X-Requested-With": "XMLHttpRequest",
      "X-Domain": config.domain,
      "X-No-Authorization": "true",
      "X-No-User-Id": "true",
      "X-Product": "SaaS"
    },
    body: "{}"
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Yêu cầu tạo state OAuth thất bại (${response.status}): ${text}`);
  }

  const data = await response.json();
  if (data.code !== 0 || !data.data?.state || !data.data?.authUrl) {
    throw new Error(`Lỗi khởi tạo OAuth CodeBuddy: ${data.msg || "thiếu state hoặc authUrl"}`);
  }

  return {
    state: data.data.state,
    authUrl: data.data.authUrl,
    pollInterval: config.pollInterval || 3000
  };
}

// Kiểm tra trạng thái cấp phép OAuth theo state định danh
export async function pollOAuthToken(state) {
  const config = CODEBUDDY_GLOBAL;
  const response = await fetch(`${config.tokenUrl}?state=${encodeURIComponent(state)}`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": config.oauthUserAgent,
      "X-Requested-With": "XMLHttpRequest",
      "X-Domain": config.domain,
      "X-No-Authorization": "true",
      "X-No-User-Id": "true",
      "X-No-Enterprise-Id": "true",
      "X-No-Department-Info": "true",
      "X-Product": "SaaS"
    }
  });

  if (!response.ok) {
    return {
      success: false,
      pending: false,
      error: `Lỗi kết nối kiểm tra mã (${response.status})`
    };
  }

  const data = await response.json();
  if (data.code === 0 && data.data?.accessToken) {
    const expiresIn = data.data.expiresIn || 86400;
    const expiresAt = Date.now() + expiresIn * 1000;
    saveAuth({
      accessToken: data.data.accessToken,
      refreshToken: data.data.refreshToken || "",
      tokenType: data.data.tokenType || "Bearer",
      expiresIn,
      expiresAt
    });
    return {
      success: true,
      pending: false,
      accessToken: data.data.accessToken,
      expiresAt
    };
  }

  if (data.code === 11217) {
    return {
      success: false,
      pending: true,
      message: "Đang chờ người dùng đăng nhập trong trình duyệt"
    };
  }

  return { success: false, pending: false, error: data.msg || "Lỗi xác thực không xác định" };
}

// Làm mới access token bằng refresh token
export async function refreshOAuthToken() {
  const auth = getAuth();
  if (!auth || !auth.refreshToken) {
    throw new Error("Không tìm thấy refresh token để làm mới");
  }

  const config = CODEBUDDY_GLOBAL;
  const response = await fetch(config.refreshUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": config.oauthUserAgent,
      "X-Requested-With": "XMLHttpRequest",
      "X-Domain": config.domain,
      "X-Refresh-Token": auth.refreshToken,
      "X-Auth-Refresh-Source": "plugin",
      "X-Product": "SaaS"
    },
    body: "{}"
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Làm mới token thất bại (${response.status}): ${text}`);
  }

  const data = await response.json();
  if (data.code !== 0 || !data.data?.accessToken) {
    throw new Error(`Làm mới token thất bại: ${data.msg || "không nhận được accessToken mới"}`);
  }

  const expiresIn = data.data.expiresIn || 86400;
  const expiresAt = Date.now() + expiresIn * 1000;
  saveAuth({
    accessToken: data.data.accessToken,
    refreshToken: data.data.refreshToken || auth.refreshToken,
    expiresIn,
    expiresAt
  });

  return {
    accessToken: data.data.accessToken,
    expiresAt
  };
}

// Lấy access token hợp lệ và tự động làm mới nếu sắp hết hạn
export async function getValidAccessToken() {
  const auth = getAuth();
  if (!auth || !auth.accessToken) {
    return null;
  }

  const BUFFER_TIME_MS = 5 * 60 * 1000;
  if (auth.expiresAt && Date.now() + BUFFER_TIME_MS >= auth.expiresAt) {
    if (auth.refreshToken) {
      try {
        const refreshed = await refreshOAuthToken();
        return refreshed.accessToken;
      } catch (err) {
        console.warn("[OAuth] Không thể làm mới token:", err.message);
        return auth.accessToken;
      }
    }
  }

  return auth.accessToken;
}
