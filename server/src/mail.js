// E-mail transacional pelo SMTP comum dos apps m3d.pro (/etc/m3d/comum.env). Sem SMTP, não envia.
import nodemailer from 'nodemailer';
const env = process.env;
const mailer = env.SMTP_HOST && env.SMTP_USER ? nodemailer.createTransport({
  host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 465), secure: env.SMTP_SECURE !== 'false',
  auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
}) : null;
export const emailPronto = () => !!mailer;
export async function enviarEmail(para, assunto, texto) {
  if (!mailer) throw new Error('SMTP não configurado');
  await mailer.sendMail({ from: env.MAIL_FROM || `JAH · m3d.pro <${env.SMTP_USER}>`, to: para, subject: assunto,
    text: texto + '\n\n— JAH · Jogos e Altas Habilidades · jah.m3d.pro\nSe você não pediu este código, ignore esta mensagem.' });
}
