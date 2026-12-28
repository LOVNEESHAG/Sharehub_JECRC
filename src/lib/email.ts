import type { AppConfig } from "../config.js";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailSendResult {
  provider: string;
  messageId?: string;
}

export interface EmailProvider {
  readonly name: string;
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export class ConsoleEmailProvider implements EmailProvider {
  readonly name = "console";
  async send(message: EmailMessage): Promise<EmailSendResult> {
    // Log metadata only — never OTP codes or recipient PII in structured logs.
    console.info(`[email:console] dispatched subject="${message.subject}"`);
    return { provider: this.name, messageId: `console-${Date.now()}` };
  }
}

export class ResendEmailProvider implements EmailProvider {
  readonly name = "resend";
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`Resend HTTP ${res.status}`);
    }
    const data = (await res.json()) as { id?: string };
    return { provider: this.name, messageId: data.id };
  }
}

export class BrevoEmailProvider implements EmailProvider {
  readonly name = "brevo";
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const match = this.from.match(/^(.*?)<(.+?)>$/);
    const sender = match
      ? { name: match[1]?.trim() || "ShareHub", email: match[2]!.trim() }
      : { name: "ShareHub", email: this.from.trim() };

    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": this.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        sender,
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text,
        htmlContent: message.html,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      throw new Error(`Brevo HTTP ${res.status}`);
    }
    const data = (await res.json()) as { messageId?: string };
    return { provider: this.name, messageId: data.messageId };
  }
}

export class FailoverEmailProvider implements EmailProvider {
  readonly name: string;
  constructor(
    private readonly primary: EmailProvider,
    private readonly fallback?: EmailProvider,
  ) {
    this.name = fallback ? `${primary.name}+${fallback.name}` : primary.name;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    try {
      return await this.primary.send(message);
    } catch (primaryErr) {
      if (!this.fallback) throw primaryErr;
      return await this.fallback.send(message);
    }
  }
}

function buildSingleProvider(
  name: "console" | "resend" | "brevo",
  config: AppConfig,
): EmailProvider {
  if (name === "resend") {
    return new ResendEmailProvider(config.RESEND_API_KEY ?? "", config.EMAIL_FROM);
  }
  if (name === "brevo") {
    return new BrevoEmailProvider(config.BREVO_API_KEY ?? "", config.EMAIL_FROM);
  }
  return new ConsoleEmailProvider();
}

export function createEmailProvider(config: AppConfig): EmailProvider {
  const primary = buildSingleProvider(config.EMAIL_PROVIDER, config);
  const fallback =
    config.EMAIL_FALLBACK_PROVIDER !== "none" &&
    config.EMAIL_FALLBACK_PROVIDER !== config.EMAIL_PROVIDER
      ? buildSingleProvider(config.EMAIL_FALLBACK_PROVIDER, config)
      : undefined;
  return new FailoverEmailProvider(primary, fallback);
}

export function renderEmailTemplate(
  template: string,
  payload: Record<string, unknown>,
): { subject: string; text: string; html: string } {
  const safeStr = (v: unknown, fallback = ""): string =>
    typeof v === "string" ? v : fallback;
  const escapeHtml = (s: string): string =>
    s.replace(/[&<>"']/g, (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch,
    );

  if (template === "otp_verify" || template === "otp_reset" || template === "otp_change_email") {
    const code = safeStr(payload.code);
    const label =
      template === "otp_verify"
        ? "Verify your ShareHub email"
        : template === "otp_reset"
          ? "Reset your ShareHub password"
          : "Confirm your new ShareHub email";
    const text = `${label}\n\nYour verification code is: ${code}\nThis code expires in 10 minutes. If you did not request this, ignore this email.`;
    const html = `<p>${escapeHtml(label)}</p><p>Your verification code is: <strong>${escapeHtml(code)}</strong></p><p>This code expires in 10 minutes.</p>`;
    return { subject: label, text, html };
  }

  if (template === "register_existing_notice") {
    const subject = "ShareHub sign-up attempt";
    const text =
      "Someone tried to register a ShareHub account using your email address. Your existing account is safe; if this wasn't you, no action is needed.";
    return { subject, text, html: `<p>${escapeHtml(text)}</p>` };
  }

  if (template === "email_change_alert") {
    const subject = "Security alert: Email change requested on ShareHub";
    const text =
      "A request was made to change the email address on your ShareHub account. If this wasn't you, reset your password immediately.";
    return { subject, text, html: `<p>${escapeHtml(text)}</p>` };
  }

  if (template === "password_changed_notice") {
    const subject = "Your ShareHub password was changed";
    const text =
      "Your ShareHub account password was just reset and all active sessions were signed out. If this wasn't you, contact support immediately.";
    return { subject, text, html: `<p>${escapeHtml(text)}</p>` };
  }

  const subject = safeStr(payload.subject, "ShareHub Notification");
  const body = safeStr(payload.message, "You have a new update on ShareHub. Log in to view details.");
  return {
    subject,
    text: body,
    html: `<p>${escapeHtml(body)}</p>`,
  };
}
