import { NextResponse } from 'next/server';
import { verifyAdminRequest } from '@/src/lib/serverAdminAuth';
import { serverAdminSupabase } from '@/src/lib/serverSupabase';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(req: Request) {
  try {
    const isAuthorized = await verifyAdminRequest(req);
    if (!isAuthorized) {
      return NextResponse.json(
        { ok: false, error: 'Unauthorized: Admin authentication required.' },
        { status: 401 }
      );
    }

    // Fetch all admin datasets via service_role to bypass per-user RLS restrictions
    const [
      usersRes,
      plansRes,
      paymentsRes,
      userPlansRes,
      depositsRes,
      withdrawalsRes,
      rewardsRes,
      weeklySalariesRes,
      referralCollectionsRes,
      feedbacksRes,
      adminMessagesRes,
      settingsRes,
      pageViewsRes,
    ] = await Promise.all([
      serverAdminSupabase.from('profiles').select('*', { count: 'exact' }),
      serverAdminSupabase.from('plans').select('*').order('plan_number', { ascending: true }),
      serverAdminSupabase.from('payment_methods').select('*').order('id', { ascending: true }),
      serverAdminSupabase.from('user_plans').select('*').order('created_at', { ascending: false }),
      serverAdminSupabase.from('deposits').select('*').order('created_at', { ascending: false }),
      serverAdminSupabase.from('withdrawals').select('*').order('created_at', { ascending: false }),
      serverAdminSupabase.from('daily_rewards').select('*'),
      serverAdminSupabase.from('weekly_salary_collections').select('*'),
      serverAdminSupabase.from('referral_collections').select('*'),
      serverAdminSupabase.from('feedbacks').select('*').order('created_at', { ascending: false }),
      serverAdminSupabase.from('admin_messages').select('*').order('created_at', { ascending: false }),
      serverAdminSupabase.from('app_settings').select('*'),
      serverAdminSupabase.from('page_views').select('*').order('created_at', { ascending: false }),
    ]);

    const users = usersRes.data || [];
    const usersCount = usersRes.count ?? users.length;
    const plans = plansRes.data || [];
    const rawPayments = paymentsRes.data || [];
    const rawUserPlans = userPlansRes.data || [];
    const rawDeposits = depositsRes.data || [];
    const rawWithdrawals = withdrawalsRes.data || [];
    const allRewards = rewardsRes.data || [];
    const weeklySalaries = weeklySalariesRes.data || [];
    const referralCollections = referralCollectionsRes.data || [];
    const rawFeedbacks = feedbacksRes.data || [];
    const rawAdminMessages = adminMessagesRes.data || [];
    const settings = settingsRes.data || [];
    const pageViews = pageViewsRes.data || [];

    // Build lookup maps so joins never fail or drop rows when an FK is null
    const profileMap = new Map<string, any>();
    for (const u of users) {
      if (u?.id) profileMap.set(String(u.id), u);
    }

    const planMap = new Map<string, any>();
    for (const p of plans) {
      if (p?.id !== undefined && p?.id !== null) planMap.set(String(p.id), p);
    }

    const paymentMethodMap = new Map<string, any>();
    for (const pm of rawPayments) {
      if (pm?.id !== undefined && pm?.id !== null) paymentMethodMap.set(String(pm.id), pm);
    }

    const enrichedUserPlans = rawUserPlans.map((up: any) => ({
      ...up,
      profiles: profileMap.get(String(up.user_id)) || null,
      plans: planMap.get(String(up.plan_id)) || null,
    }));

    const enrichedDeposits = rawDeposits.map((dep: any) => ({
      ...dep,
      profiles: profileMap.get(String(dep.user_id)) || null,
      plans: planMap.get(String(dep.plan_id)) || null,
      payment_methods: paymentMethodMap.get(String(dep.platform_method_id)) || null,
    }));

    const pendingDeposits = enrichedDeposits.filter(
      (d: any) => String(d?.status || '').trim().toLowerCase() === 'pending'
    );

    const enrichedWithdrawals = rawWithdrawals.map((w: any) => ({
      ...w,
      profiles: profileMap.get(String(w.user_id)) || null,
    }));

    const pendingWithdrawals = enrichedWithdrawals.filter(
      (w: any) => String(w?.status || '').trim().toLowerCase() === 'pending'
    );

    const enrichedFeedbacks = rawFeedbacks.map((fb: any) => ({
      ...fb,
      profiles: profileMap.get(String(fb.user_id)) || null,
    }));

    const enrichedAdminMessages = rawAdminMessages.map((msg: any) => ({
      ...msg,
      profiles: profileMap.get(String(msg.user_id)) || null,
    }));

    return NextResponse.json(
      {
        ok: true,
        data: {
          users,
          usersCount,
          plans,
          paymentMethods: rawPayments,
          userPlans: enrichedUserPlans,
          pendingDeposits,
          allDeposits: enrichedDeposits,
          pendingWithdrawals,
          allWithdrawals: enrichedWithdrawals,
          allRewards,
          weeklySalaries,
          referralCollections,
          feedbacks: enrichedFeedbacks,
          adminMessages: enrichedAdminMessages,
          settings,
          pageViews,
        },
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        },
      }
    );
  } catch (err: any) {
    console.error('API /api/admin/data error:', err);
    return NextResponse.json(
      { ok: false, error: err?.message || 'Server error loading admin data.' },
      { status: 500 }
    );
  }
}
