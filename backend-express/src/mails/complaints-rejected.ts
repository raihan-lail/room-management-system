import {
  escapeHtml,
  escapeHtmlMultiline,
  formatEmailDate,
  formatEmailLabel,
} from "./helpers.js";
import type { EmailContent } from "./types.js";

interface ComplaintRejectedEmailInput {
  residentName: string;
  bookingNumber: string;
  siteName: string;
  locationName: string;
  roomName: string;
  complaintTitle: string;
  complaintCategory: string;
  complaintPriority: string;
  complaintDescription: string;
  submittedAt: Date;
  rejectedAt: Date;
  reason?: string;
}

export function buildComplaintRejectedEmail(
  input: ComplaintRejectedEmailInput
): EmailContent {
  const residentName = escapeHtml(input.residentName);
  const bookingNumber = escapeHtml(input.bookingNumber);
  const siteName = escapeHtml(input.siteName);
  const locationName = escapeHtml(input.locationName);
  const roomName = escapeHtml(input.roomName);
  const complaintTitle = escapeHtml(input.complaintTitle);
  const complaintCategory = escapeHtml(input.complaintCategory);
  const complaintPriority = escapeHtml(
    formatEmailLabel(input.complaintPriority)
  );

  const submittedAt = formatEmailDate(input.submittedAt);
  const rejectedAt = formatEmailDate(input.rejectedAt);

  const details: Array<[string, string]> = [
    ["Booking ID", bookingNumber],
    ["Site", siteName],
    ["Location", locationName],
    ["Room", roomName],
    ["Category", complaintCategory],
    ["Priority", complaintPriority],
    ["Submitted date", submittedAt],
    ["Rejected date", rejectedAt],
    ["Status", "Rejected"],
  ];

  const detailRows = details
    .map(
      ([label, value]) => `
                    <tr>
                      <td style="padding:11px 0;border-bottom:1px solid #e6e8ee;font-size:13px;color:#5a6275;width:45%;">${label}</td>
                      <td style="padding:11px 0;border-bottom:1px solid #e6e8ee;font-size:13px;color:#1a1f2e;font-weight:600;text-align:right;">${value}</td>
                    </tr>`,
    )
    .join("");

  const reasonSection = input.reason
    ? `
            <tr>
              <td style="padding:20px 32px 0;">
                <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase;color:#5a6275;">Reason</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f7f8fb;border:1px solid #dfe3ea;border-radius:6px;">
                  <tr>
                    <td style="padding:14px 16px;font-size:13px;line-height:1.7;color:#1a1f2e;">
                      ${escapeHtmlMultiline(input.reason)}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>`
    : "";

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Complaint Rejected</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f2f4f8;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f2f4f8;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #dfe3ea;border-radius:8px;overflow:hidden;">
            <tr>
              <td style="background-color:#273896;padding:22px 32px;">
                <div style="font-size:11px;letter-spacing:1.6px;text-transform:uppercase;color:#c9d0f0;">Camp Management System</div>
                <div style="margin-top:4px;font-size:20px;font-weight:700;color:#ffffff;">Complaint Rejected</div>
              </td>
            </tr>

            <tr>
              <td style="padding:28px 32px 0;">
                <p style="margin:0 0 10px;font-size:14px;color:#1a1f2e;">Dear ${residentName},</p>
                <p style="margin:0;font-size:13px;line-height:1.7;color:#5a6275;">
                  After reviewing the complaint you submitted for booking ${bookingNumber}, we are unable to accept it. Please review the details below and keep this email for your records.
                </p>
              </td>
            </tr>

            <tr>
              <td style="padding:20px 32px 0;">
                <p style="margin:0 0 4px;font-size:12px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase;color:#5a6275;">Complaint Details</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  ${detailRows}
                </table>
              </td>
            </tr>

            <tr>
              <td style="padding:20px 32px 0;">
                <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:0.8px;text-transform:uppercase;color:#5a6275;">Subject</p>
                <p style="margin:0 0 12px;font-size:13px;line-height:1.6;color:#1a1f2e;font-weight:600;">${complaintTitle}</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f7f8fb;border:1px solid #dfe3ea;border-radius:6px;">
                  <tr>
                    <td style="padding:14px 16px;font-size:13px;line-height:1.7;color:#1a1f2e;">
                      ${escapeHtmlMultiline(input.complaintDescription)}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            ${reasonSection}

            <tr>
              <td style="padding:24px 32px 0;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f7f8fb;border:1px solid #dfe3ea;border-radius:6px;">
                  <tr>
                    <td style="padding:14px 16px;font-size:12px;line-height:1.6;color:#5a6275;">
                      If you need any assistance regarding this complaint, please contact the reception or site staff.
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <tr>
              <td style="padding:24px 32px 28px;">
                <p style="margin:0;font-size:11px;line-height:1.6;color:#8a90a2;">
                  This is an automated message from the Camp Management System. Please do not reply to this email.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const textLines = [
    `Dear ${input.residentName},`,
    "",
    `After reviewing the complaint you submitted for booking ${input.bookingNumber}, we are unable to accept it.`,
    "",
    "Complaint Details",
    `Booking ID: ${input.bookingNumber}`,
    `Site: ${input.siteName}`,
    `Location: ${input.locationName}`,
    `Room: ${input.roomName}`,
    `Category: ${input.complaintCategory}`,
    `Priority: ${formatEmailLabel(input.complaintPriority)}`,
    `Submitted date: ${submittedAt}`,
    `Rejected date: ${rejectedAt}`,
    "Status: Rejected",
    "",
    `Subject: ${input.complaintTitle}`,
    "",
    input.complaintDescription,
    "",
    ...(input.reason ? ["Reason", input.reason, ""] : []),
    "If you need any assistance regarding this complaint, please contact the reception or site staff.",
    "",
    "This is an automated message from the Camp Management System. Please do not reply to this email.",
  ];

  return {
    subject: "Complaints Rejected",
    html,
    text: textLines.join("\n"),
  };
}
