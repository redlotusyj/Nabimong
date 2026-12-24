import nodemailer from 'nodemailer';

export interface Mail {
  to: string;
  subject: string;
  code: string;
}

export interface Mailer {
  live: boolean;
  send(mail: Mail): Promise<void>;
}

export function createMailer(env: NodeJS.ProcessEnv = process.env): Mailer {
  if (!env.SMTP_USER || !env.SMTP_PASS) {
    return {
      live: false,
      async send({ to, subject, code }) {
        console.log(`\n[메일 미설정] ${to} / ${subject}\n  인증번호: ${code}\n`);
      },
    };
  }
  const port = Number(env.SMTP_PORT || 465);
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST || 'smtp.gmail.com',
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  });
  return {
    live: true,
    async send({ to, subject, code }) {
      await transport.sendMail({
        from: { name: '나비몽', address: env.SMTP_USER },
        to,
        subject,
        text: `인증번호: ${code}\n\n나비몽 화면에 입력해 주세요. 10분 동안 쓸 수 있습니다.\n요청한 적이 없다면 이 메일은 무시하셔도 됩니다.`,
      });
    },
  };
}
