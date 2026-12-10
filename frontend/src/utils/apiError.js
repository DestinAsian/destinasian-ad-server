const firstNonEmptyString = (...values) =>
  values.find((value) => typeof value === "string" && value.trim())?.trim();

const withBannerAdLabels = (message) =>
  message.replace(/\b(?:(an) )?(ad) (unit)(s?)\b/gi, (_, article, ad, unit, plural) => {
    const banner = ad === "AD" ? "BANNER" : ad === "Ad" ? "Banner" : "banner";
    const label = unit === "UNIT" ? "AD" : unit === "Unit" ? "Ad" : "ad";
    const prefix = article ? `${article[0]} ` : "";
    return `${prefix}${banner} ${label}${plural}`;
  });

export const getApiErrorMessage = (error, fallbackMessage) => {
  const responseData = error?.response?.data;

  if (typeof responseData === "string" && responseData.trim()) {
    return withBannerAdLabels(responseData.trim());
  }

  const validationMessage = Array.isArray(responseData?.errors)
    ? responseData.errors
        .map((entry) =>
          typeof entry === "string" ? entry : entry?.message || entry?.msg,
        )
        .find((message) => typeof message === "string" && message.trim())
    : null;

  const serverMessage = firstNonEmptyString(
    responseData?.error,
    responseData?.message,
    responseData?.details?.message,
    validationMessage,
  );
  if (serverMessage) return withBannerAdLabels(serverMessage);

  if (!error?.response && error?.message === "Network Error") {
    return "Unable to connect to the server. Check your connection and try again.";
  }

  if (error?.code === "ECONNABORTED") {
    return "The request timed out. Please try again.";
  }

  return withBannerAdLabels(firstNonEmptyString(error?.message, fallbackMessage) || "Something went wrong. Please try again.");
};

