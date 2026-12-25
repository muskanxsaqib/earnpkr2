import { NextResponse } from 'next/server';
import { getAuthenticatedUser, serverAdminSupabase } from '@/src/lib/serverSupabase';

export async function POST(req: Request) {
  try {
    const { user, error: authError } = await getAuthenticatedUser(req);
    if (!user) {
      return NextResponse.json(
        { ok: false, error: authError || 'Authentication required. Please log in again.' },
        { status: 401 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const {
      plan_id,
      plan_number,
      payment_method_id,
      payment_method_name,
      payment_method_account,
      payment_method_holder,
      amount,
      sender_method,
      sender_name,
      sender_account,
      screenshot_url,
    } = body;

    if (!sender_name || !sender_account || !screenshot_url) {
      return NextResponse.json(
        { ok: false, error: 'Sender name, account/TXN ID, and payment screenshot are required.' },
        { status: 400 }
      );
    }

    // 1. Ensure profile exists for user
    const { data: existingProfile } = await serverAdminSupabase
      .from('profiles')
      .select('id, is_banned, status')
      .eq('id', user.id)
      .maybeSingle();

    if (existingProfile?.is_banned || existingProfile?.status === 'banned') {
      return NextResponse.json(
        { ok: false, error: 'Your account is suspended. Cannot submit deposit.' },
        { status: 403 }
      );
    }

    // 2. Resolve Plan ID & Price safely
    let resolvedPlanId: number | null = null;
    let resolvedPlanPrice = Number(amount || 0);

    if (plan_id !== undefined && plan_id !== null && !Number.isNaN(Number(plan_id))) {
      const { data: pById } = await serverAdminSupabase
        .from('plans')
        .select('id, plan_price')
        .eq('id', Number(plan_id))
        .maybeSingle();
      if (pById) {
        resolvedPlanId = pById.id;
        if (!resolvedPlanPrice || resolvedPlanPrice <= 0) {
          resolvedPlanPrice = Number(pById.plan_price || 0);
        }
      }
    }

    if (!resolvedPlanId && plan_number !== undefined && plan_number !== null && !Number.isNaN(Number(plan_number))) {
      const { data: pByNum } = await serverAdminSupabase
        .from('plans')
        .select('id, plan_price')
        .eq('plan_number', Number(plan_number))
        .maybeSingle();
      if (pByNum) {
        resolvedPlanId = pByNum.id;
        if (!resolvedPlanPrice || resolvedPlanPrice <= 0) {
          resolvedPlanPrice = Number(pByNum.plan_price || 0);
        }
      }
    }

    if (!resolvedPlanId) {
      const { data: firstPlan } = await serverAdminSupabase
        .from('plans')
        .select('id, plan_price')
        .order('plan_number', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (firstPlan) {
        resolvedPlanId = firstPlan.id;
        if (!resolvedPlanPrice || resolvedPlanPrice <= 0) {
          resolvedPlanPrice = Number(firstPlan.plan_price || 250);
        }
      }
    }

    if (!resolvedPlanId) {
      return NextResponse.json(
        { ok: false, error: 'Selected plan could not be found in database.' },
        { status: 400 }
      );
    }

    if (!resolvedPlanPrice || resolvedPlanPrice <= 0) {
      resolvedPlanPrice = 250;
    }

    // 3. Resolve Payment Method ID safely (create fallback via service_role if empty)
    let resolvedMethodId: number | null = null;
    if (payment_method_id !== undefined && payment_method_id !== null && !Number.isNaN(Number(payment_method_id))) {
      const { data: pmById } = await serverAdminSupabase
        .from('payment_methods')
        .select('id')
        .eq('id', Number(payment_method_id))
        .maybeSingle();
      if (pmById) {
        resolvedMethodId = pmById.id;
      }
    }

    if (!resolvedMethodId) {
      const { data: activePm } = await serverAdminSupabase
        .from('payment_methods')
        .select('id')
        .eq('is_active', true)
        .neq('method_name', 'SYSTEM_SECURITY')
        .limit(1)
        .maybeSingle();

      if (activePm) {
        resolvedMethodId = activePm.id;
      } else {
        const pmPayload: Record<string, any> = {
          method_name: String(payment_method_name || sender_method || 'EasyPaisa').trim(),
          account_number: String(payment_method_account || '03000000000').trim(),
          account_title: String(payment_method_holder || 'Task Earn Hub').trim(),
          is_active: true,
        };
        let pmInsert = await serverAdminSupabase
          .from('payment_methods')
          .insert(pmPayload)
          .select('id')
          .maybeSingle();

        if (pmInsert.error) {
          delete pmPayload.account_title;
          pmPayload.account_name = String(payment_method_holder || 'Task Earn Hub').trim();
          pmInsert = await serverAdminSupabase
            .from('payment_methods')
            .insert(pmPayload)
            .select('id')
            .maybeSingle();
        }
        if (pmInsert.data?.id) {
          resolvedMethodId = pmInsert.data.id;
        }
      }
    }

    const combinedSenderName = `${String(sender_method || payment_method_name || 'Wallet').trim()} - ${String(sender_name).trim()}`;
    const cleanMethod = String(payment_method_name || sender_method || 'EasyPaisa').trim();
    const cleanAccount = String(sender_account).trim();
    const cleanScreenshot = String(screenshot_url).trim();

    const insertPayload: Record<string, any> = {
      user_id: user.id,
      plan_id: resolvedPlanId,
      platform_method_id: resolvedMethodId,
      amount: resolvedPlanPrice,
      method: cleanMethod,
      user_account_name: combinedSenderName,
      user_account_number: cleanAccount,
      screenshot_url: cleanScreenshot,
      receipt_url: cleanScreenshot,
      status: 'pending',
    };

    let { data: inserted, error: insertError } = await serverAdminSupabase
      .from('deposits')
      .insert(insertPayload)
      .select('*')
      .single();

    // Fallback in case older DB schema lacks receipt_url or method columns
    if (insertError && (insertError.code === '42703' || insertError.message?.includes('column'))) {
      const minimalPayload = {
        user_id: user.id,
        plan_id: resolvedPlanId,
        platform_method_id: resolvedMethodId,
        amount: resolvedPlanPrice,
        user_account_name: combinedSenderName,
        user_account_number: cleanAccount,
        screenshot_url: cleanScreenshot,
        status: 'pending',
      };
      const retry = await serverAdminSupabase
        .from('deposits')
        .insert(minimalPayload)
        .select('*')
        .single();
      inserted = retry.data;
      insertError = retry.error;
    }

    if (insertError || !inserted) {
      return NextResponse.json(
        { ok: false, error: insertError?.message || 'Failed to save deposit request.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      deposit: inserted,
      message: 'Deposit submitted successfully and is pending admin approval.',
    });
  } catch (err: any) {
    console.error('API /api/deposits/submit error:', err);
    return NextResponse.json(
      { ok: false, error: err?.message || 'Server error submitting deposit.' },
      { status: 500 }
    );
  }
}
