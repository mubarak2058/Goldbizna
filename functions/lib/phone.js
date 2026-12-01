// Kenyan mobile number normalization shared by customer messaging and tests.
export function normalizeKenyanPhone(value) {
  let phone = String(value || "").replace(/[\\s().-]/g, "");
  if (phone.startsWith("00")) phone = "+" + phone.slice(2);
  if (/^0[17]\\d{8}$/.test(phone)) phone = "+254" + phone.slice(1);
  else if (/^254[17]\\d{8}$/.test(phone)) phone = "+" + phone;
  else if (/^[17]\\d{8}$/.test(phone)) phone = "+254" + phone;
  return /^\\+254[17]\\d{8}$/.test(phone) ? phone : "";
}
