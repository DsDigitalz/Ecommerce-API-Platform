import nodemailer from 'nodemailer';
import { Job } from 'bullmq';
import { env } from '../../config/env';
import { logger } from '../../common/utils/logger';

const transporter = nodemailer.createTransport({
  host: env.SMTP_HOST,
  port: env.SMTP_PORT,
  secure: env.SMTP_SECURE,
  auth: env.SMTP_USER
    ? {
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
      }
    : undefined,
});

export async function processEmailJob(
  job: Job<{ to: string; subject: string; html: string }>
): Promise<void> {
  const { to, subject, html } = job.data;
  await transporter.sendMail({
    from: env.EMAIL_FROM,
    to,
    subject,
    html,
  });
  logger.info({ jobId: job.id, to, subject }, 'Email delivered');
}
