import { Router } from 'express';
import { Resend } from 'resend';
import db from '../database';
import { generateMagicToken } from '../types';
import { translations } from '../translations';

const authRouter = Router();
const resend = new Resend(process.env.RESEND_API_KEY);

authRouter.get('/login', (req, res) => {
    res.render('login');
});

authRouter.get('/set-lang/:lang', (req, res) => {
    const lang = req.params.lang;
    if (lang === 'en' || lang === 'fr') {
        req.session.lang = lang;
        req.session.langChosenExplicitly = true;
        // If user is logged in, update their preference in the DB as well
        if (req.session.userId) {
            db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(lang, req.session.userId);
        }
    }
    res.redirect(req.get('Referrer') || '/');
});

authRouter.get('/set-city/:city', (req, res) => {
    const city = req.params.city;
    if (city === 'paris' || city === 'berlin') {
        req.session.city = city;
        // If user is logged in, update their preference in the DB as well
        if (req.session.userId) {
            db.prepare('UPDATE users SET city = ? WHERE id = ?').run(city, req.session.userId);
        }
    }
    res.redirect(req.get('Referrer') || '/');
});

authRouter.post('/login', async (req, res) => {
    const { email } = req.body;
    const sessionLang: 'en' | 'fr' = req.session.lang === 'fr' ? 'fr' : 'en';
    if (!email) {
        const t = (key: string) => translations[sessionLang][key] || key;
        return res.status(400).send(t('email_required'));
    }

    const existingUser = db.prepare('SELECT lang FROM users WHERE LOWER(email) = LOWER(?)').get(email.trim()) as { lang: string | null } | undefined;
    const emailLang: 'en' | 'fr' = !req.session.langChosenExplicitly && (existingUser?.lang === 'en' || existingUser?.lang === 'fr')
        ? existingUser.lang
        : sessionLang;
    const t = (key: string) => translations[emailLang][key] || key;

    const token = generateMagicToken(email);

    const protocol = req.protocol;
    const magicLink = `${protocol}://${req.get('host')}/verify?token=${token}`;

    try {
        const { data, error } = await resend.emails.send({
            from: process.env.EMAIL_FROM || 'onboarding@resend.dev',
            to: email,
            subject: t('email_subject'),
            html: `
                <div style="font-family: Helvetica, Arial, sans-serif; max-width: 500px; margin: 40px auto; padding: 30px; border: 1px solid #e1e4e8; border-radius: 8px; text-align: center; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);">
                    <h2 style="color: #24292e; margin-top: 0;">${t('email_welcome')}</h2>
                    <p style="color: #586069; font-size: 16px; line-height: 1.5;">${t('email_click_link')}</p>
                    <div style="margin: 30px 0;">
                        <a href="${magicLink}" style="background-color: #0366d6; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-size: 16px; font-weight: 500; display: inline-block;">
                            ${t('email_log_in_now')}
                        </a>
                    </div>
                </div>
            `
        });

        if (error) {
            console.error("Resend specific error:", error);
            return res.status(500).send("Resend rejected the email.");
        }

        console.log("Resend Success! ID:", data?.id);
        res.send(`
            <div style="font-family: sans-serif; text-align: center; margin-top: 50px;">
                <h2>${t('magic_link_sent')}</h2>
                <p>${t('check_inbox')}</p>
                <p style="color: #6a737d; font-size: 14px;">${t('redirect_msg')}</p>
            </div>
            <script>
                // Listen for the login success signal from the new tab
                window.addEventListener('storage', (e) => {
                    if (e.key === 'museum_login_sync') window.location.href = '/';
                });
            </script>
        `);
    } catch (error) {
        console.error("System level error:", error);
        return res.status(500).send("The server failed to reach Resend.");
    }
});

authRouter.get('/verify', (req, res) => {
    const lang = req.session.lang || 'en';
    const t = (key: string) => translations[lang][key] || key;

    const rawToken = req.query.token as string;
    const cleanToken = rawToken ? rawToken.trim() : '';

    const tokenRecord = db.prepare(`
        SELECT a.user_id, u.email, u.lang 
        FROM auth_tokens a
        JOIN users u ON a.user_id = u.id
        WHERE a.token = ? AND a.expires_at > datetime('now') AND a.used = 0
    `).get(cleanToken) as { user_id: number; email: string; lang: string | null } | undefined;

    if (!tokenRecord) {
        return res.status(400).send(t('invalid_link'));
    }

    req.session.userId = tokenRecord.user_id;
    req.session.userEmail = tokenRecord.email;
    db.prepare('UPDATE auth_tokens SET used = 1 WHERE token = ?').run(cleanToken);

    if (req.session.langChosenExplicitly && (req.session.lang === 'en' || req.session.lang === 'fr')) {
        db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(req.session.lang, tokenRecord.user_id);
    } else if (tokenRecord.lang === 'en' || tokenRecord.lang === 'fr') {
        req.session.lang = tokenRecord.lang;
    }

    res.send(`
        <div style="font-family: sans-serif; text-align: center; margin-top: 50px;">
            <h2>${t('login_success')}</h2>
            <p>${t('close_window')}</p>
            <p><a href="/" style="color: #0366d6;">${t('continue_in_tab')}</a></p>
        </div>
        <script>
            // Send the signal to the original tab
            localStorage.setItem('museum_login_sync', Date.now().toString());
            // Attempt to automatically close this new tab (works in most browsers when opened via email link)
            setTimeout(() => { window.close(); }, 2000);
        </script>
    `);
});

authRouter.get('/logout', (req, res) => {
    req.session.destroy((err) => {
        if (err) {
            console.error("Error destroying session:", err);
            return res.status(500).send("Could not log out.");
        }
        res.clearCookie('connect.sid');
        res.redirect('/');
    });
});

export default authRouter;
