'use client';

// The public home page. Links to /login and /register are plain <a> on purpose: a full page
// load drops the client router cache, so `/` after signing in is the app, not this page.

import { Logo } from '../../components/logo';
import { LanguageSwitch } from '../../components/shell/language-switch';
import { tr } from '../../lib/i18n';
import { ThemeToggle } from '../theme-toggle';
import { ActivityPicker } from './activity-picker';
import { MoneyLine } from './money-line';
import './welcome.css';

const PROMISES = [
  {
    title: 'معزولة عن أي شركة أخرى',
    text: 'العزل مفروض داخل قاعدة البيانات نفسها، وليس في الشاشات فقط.',
  },
  { title: 'دخول بخطوتين', text: 'رمز من هاتفك بعد كلمة المرور.' },
  { title: 'الدعم يدخل بإذنك فقط', text: 'تسمح له 24 ساعة، وتُنهيها متى شئت.' },
  { title: 'خذ بياناتك متى أردت', text: 'تنزيل كامل لبيانات شركتك في ملف واحد.' },
] as const;

function Brand() {
  return (
    <>
      <Logo className="hp-logo" />
      <span dir="ltr">Trova</span>
    </>
  );
}

export function HomePage() {
  return (
    <div className="hp">
      <header className="hp-hero hp-ink">
        <div className="hp-wrap hp-bar">
          <a className="hp-brand" href="#top" id="top">
            <Brand />
          </a>
          <nav className="hp-nav" aria-label={tr('أقسام الصفحة')}>
            <a href="#work">{tr('نشاطك')}</a>
            <a href="#trust">{tr('أمان بياناتك')}</a>
            <a href="#till">{tr('الكاشير')}</a>
          </nav>
          <a className="hp-signin" href="/login">
            {tr('تسجيل الدخول')}
          </a>
        </div>
        <div className="hp-wrap hp-lead">
          <h1>{tr('اعرف أين ستقف أموالك قبل نهاية الشهر')}</h1>
          <div className="hp-lead-row">
            <p>
              {tr(
                'تروفا يجمع البيع والمخزون والرواتب والحسابات في مكان واحد، ويوضح لك كل يوم ما معك الآن وما هو قادم.',
              )}
            </p>
            <a className="hp-cta hp-cta-peach" href="/register">
              {tr('ابدأ تجربة 14 يومًا')}
            </a>
          </div>
        </div>
        <MoneyLine />
      </header>

      <main>
        <section id="work" className="hp-wrap hp-block">
          <h2>{tr('برنامج يتكلم لغة شغلك')}</h2>
          <p className="hp-sub">{tr('اختر نشاطك، فتظهر لك الأقسام التي تحتاجها فقط.')}</p>
          <ActivityPicker />
        </section>

        <section id="till" className="hp-till">
          <div className="hp-wrap hp-till-in">
            <div className="hp-till-text">
              <h2>{tr('انقطع الإنترنت؟ البيع مستمر')}</h2>
              <p>
                {tr(
                  'يستمر البيع بدون إنترنت، وتنتقل الفواتير إلى الحسابات والمخزون عند عودة الاتصال.',
                )}
              </p>
            </div>
            <img
              src="/home/pos.webp"
              width={1272}
              height={690}
              loading="lazy"
              decoding="async"
              alt={tr('شاشة الكاشير في تروفا: الأصناف وسلة البيع والإجمالي مع الضريبة')}
            />
          </div>
        </section>

        <section className="hp-wrap hp-block hp-safety">
          <div className="hp-phone">
            <img
              src="/home/phone.webp"
              width={390}
              height={800}
              loading="lazy"
              decoding="async"
              alt={tr('شاشة اليوم في تروفا على الموبايل: الرصيد الحالي والمدفوعات القادمة')}
            />
          </div>
          <div id="trust" className="hp-safety-text">
            <h2>{tr('بيانات شركتك تخصك وحدك')}</h2>
            <dl>
              {PROMISES.map((promise) => (
                <div key={promise.title}>
                  <dt>{tr(promise.title)}</dt>
                  <dd>{tr(promise.text)}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="hp-band">
          <div className="hp-wrap hp-band-in">
            <h2>{tr('جرّبه على شغلك 14 يومًا مجانًا')}</h2>
            <a className="hp-cta hp-cta-ink" href="/register">
              {tr('ابدأ تجربة 14 يومًا')}
            </a>
          </div>
        </section>
      </main>

      <footer className="hp-foot hp-ink">
        <div className="hp-wrap hp-foot-in">
          <span className="hp-brand hp-brand-sm">
            <Brand />
          </span>
          <span className="hp-about">{tr('نظام إدارة الشركات في السعودية ومصر')}</span>
          <a href="/login">{tr('تسجيل الدخول')}</a>
          <a href="/register">{tr('إنشاء حساب')}</a>
          <div className="hp-tools">
            <LanguageSwitch />
            <ThemeToggle />
          </div>
        </div>
      </footer>
    </div>
  );
}
