import { auth } from '@clerk/nextjs/server';
import { getTranslations } from 'next-intl/server';

import { InAppBrowserBanner } from '@/components/InAppBrowserBanner';
import { DashboardHeader } from '@/features/dashboard/DashboardHeader';
import { isPricingEnabled } from '@/libs/paddleConfig';
import { shouldShowPricingNav } from '@/libs/pricingNav';
import { countPublishedQuizzes } from '@/libs/pricingNavQuery';
import { ensureTrialRecord } from '@/libs/trial';
import { getUiMode } from '@/libs/uiModeServer';

export async function generateMetadata(props: { params: { locale: string } }) {
  const t = await getTranslations({
    locale: props.params.locale,
    namespace: 'Dashboard',
  });

  return {
    title: t('meta_title'),
    description: t('meta_description'),
  };
}

export default async function DashboardLayout(props: { children: React.ReactNode }) {
  const t = await getTranslations('DashboardLayout');

  // 進入 dashboard 即起算 30 天 Pro 試用（idempotent，第 2 次以後純 SELECT）
  const { userId } = await auth();
  if (userId) {
    await ensureTrialRecord(userId);
  }

  // 定價入口：實際出卷超過 57 份才顯示（新使用者先不看到收費）
  const showPricingNav = isPricingEnabled(process.env.NEXT_PUBLIC_PRICING_ENABLED)
    && !!userId
    && shouldShowPricingNav(await countPublishedQuizzes(userId));

  // 精簡版只留主線入口（出題 → 分享 → 看成績），其餘功能在完整版
  const uiMode = await getUiMode(userId);

  const fullMenu = [
    {
      href: '/dashboard',
      label: t('home'),
    },
    {
      href: '/dashboard/adaptive',
      label: '適性學習',
      badge: '熱門',
    },
    {
      href: '/dashboard/sims',
      label: '實作模擬',
    },
    {
      href: '/dashboard/quizzes',
      label: t('quizzes'),
    },
    {
      href: '/dashboard/review',
      label: '批閱',
    },
    {
      href: '/dashboard/vocab',
      label: '單字卡',
    },
    {
      href: '/marketplace',
      label: '市集',
    },
    // 定價入口（取代舊 PR #58；部落格 / 範本不加，避免 dashboard nav 過擠）
    ...(showPricingNav
      ? [{ href: '/pricing', label: '定價' }]
      : []),
  ];
  const simpleMenu = [
    { href: '/dashboard', label: t('home') },
    { href: '/dashboard/quizzes', label: t('quizzes') },
  ];

  return (
    <>
      <div className="shadow-md">
        <div className="mx-auto flex max-w-screen-xl items-center justify-between px-3 py-4">
          <DashboardHeader
            menu={uiMode === 'simple' ? simpleMenu : fullMenu}
            uiMode={userId ? uiMode : undefined}
          />
        </div>
      </div>

      <div className="min-h-[calc(100vh-72px)] bg-muted">
        <div className="mx-auto max-w-screen-xl px-3 pb-16 pt-6">
          <InAppBrowserBanner />
          {props.children}
        </div>
      </div>
    </>
  );
}

export const dynamic = 'force-dynamic';
