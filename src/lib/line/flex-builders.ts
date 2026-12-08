import type {
  AiSuggestedSlot,
  LinePostbackAction,
  LinePostbackPayload,
} from '@contracts/api';

// ============================================================================
// Strongly-Typed LINE Messaging API Message Objects (Zero `any`)
// ============================================================================

export interface LinePostbackActionObject {
  readonly type: 'postback';
  readonly label: string;
  readonly data: string;
  readonly displayText?: string;
}

export interface LineUriActionObject {
  readonly type: 'uri';
  readonly label: string;
  readonly uri: string;
}

export type LineActionObject = LinePostbackActionObject | LineUriActionObject;

export interface LineQuickReplyItem {
  readonly type: 'action';
  readonly action: LineActionObject;
}

export interface LineQuickReply {
  readonly items: ReadonlyArray<LineQuickReplyItem>;
}

export interface LineTextMessage {
  readonly type: 'text';
  readonly text: string;
  readonly quickReply?: LineQuickReply;
}

export interface LineFlexText {
  readonly type: 'text';
  readonly text: string;
  readonly size?: 'xxs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'xxl';
  readonly weight?: 'regular' | 'bold';
  readonly color?: string;
  readonly wrap?: boolean;
  readonly margin?: 'none' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  readonly flex?: number;
  readonly align?: 'start' | 'end' | 'center';
}

export interface LineFlexButton {
  readonly type: 'button';
  readonly style?: 'primary' | 'secondary' | 'link';
  readonly color?: string;
  readonly height?: 'sm' | 'md';
  readonly margin?: 'none' | 'xs' | 'sm' | 'md' | 'lg';
  readonly action: LineActionObject;
}

export interface LineFlexSeparator {
  readonly type: 'separator';
  readonly margin?: 'none' | 'xs' | 'sm' | 'md' | 'lg';
  readonly color?: string;
}

export type LineFlexComponent =
  | LineFlexText
  | LineFlexButton
  | LineFlexSeparator
  | LineFlexBox;

export interface LineFlexBox {
  readonly type: 'box';
  readonly layout: 'vertical' | 'horizontal' | 'baseline';
  readonly contents: ReadonlyArray<LineFlexComponent>;
  readonly spacing?: 'none' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  readonly margin?: 'none' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  readonly paddingAll?: string;
  readonly backgroundColor?: string;
  readonly cornerRadius?: string;
  readonly alignItems?: 'center' | 'flex-start' | 'flex-end';
}

export interface LineFlexBubble {
  readonly type: 'bubble';
  readonly size?: 'nano' | 'micro' | 'kilo' | 'mega' | 'giga';
  readonly header?: LineFlexBox;
  readonly body: LineFlexBox;
  readonly footer?: LineFlexBox;
}

export interface LineFlexMessage {
  readonly type: 'flex';
  readonly altText: string;
  readonly contents: LineFlexBubble;
  readonly quickReply?: LineQuickReply;
}

export type LineMessage = LineTextMessage | LineFlexMessage;

// ============================================================================
// LIFF URL Builder & Postback Parser
// ============================================================================

export function buildLiffBookingUrl(params: {
  readonly tenantId: string;
  readonly liffId?: string | null;
  readonly baseUrl?: string;
  readonly serviceIds?: ReadonlyArray<string>;
  readonly date?: string | null;
}): string {
  const query = new URLSearchParams();
  if (params.serviceIds && params.serviceIds.length > 0) {
    query.set('serviceIds', params.serviceIds.join(','));
  }
  if (params.date) {
    query.set('date', params.date);
  }
  const qs = query.toString();

  if (params.liffId && params.liffId.trim().length > 0) {
    const base = `https://liff.line.me/${encodeURIComponent(params.liffId.trim())}`;
    return qs.length > 0 ? `${base}?${qs}` : base;
  }

  const origin = (
    params.baseUrl ??
    process.env.NEXT_PUBLIC_APP_URL ??
    'https://bookmate.tw'
  ).replace(/\/$/, '');
  const path = `${origin}/liff/${encodeURIComponent(params.tenantId)}/book`;
  return qs.length > 0 ? `${path}?${qs}` : path;
}

const VALID_POSTBACK_ACTIONS: ReadonlySet<LinePostbackAction> = new Set([
  'confirm_booking',
  'request_change',
  'request_reschedule',
  'cancel_booking',
  'keep_booking',
]);

export function parsePostbackPayload(data: string): LinePostbackPayload | null {
  const params = new URLSearchParams(data);
  const action = params.get('action');
  const bookingId = params.get('bookingId');
  if (!action || !bookingId) {
    return null;
  }
  if (!VALID_POSTBACK_ACTIONS.has(action as LinePostbackAction)) {
    return null;
  }
  return {
    action: action as LinePostbackAction,
    bookingId: bookingId.trim(),
  };
}

// ============================================================================
// C-01: LINE Chat Booking Card Flex Bubble (SDD_UI.md §3.1)
// ============================================================================

export interface BookingCardFlexInput {
  readonly tenantName: string;
  readonly liffUrl: string;
  readonly serviceSummary?: string | null;
  readonly suggestedSlots?: ReadonlyArray<AiSuggestedSlot>;
  readonly isEmptyDate?: boolean;
}

export function buildBookingCardFlex(
  input: BookingCardFlexInput,
): LineFlexMessage {
  const topSlots = (input.suggestedSlots ?? []).slice(0, 3);
  const isEmpty = input.isEmptyDate === true && topSlots.length === 0;

  const bodyContents: LineFlexComponent[] = [
    {
      type: 'text',
      text: isEmpty ? '所選日期已額滿' : '為您查到近期可預約時段',
      weight: 'bold',
      size: 'md',
      color: '#2E2421',
      wrap: true,
    },
  ];

  if (input.serviceSummary) {
    bodyContents.push({
      type: 'text',
      text: input.serviceSummary,
      size: 'sm',
      color: '#6E615B',
      margin: 'sm',
      wrap: true,
    });
  }

  if (isEmpty) {
    bodyContents.push({
      type: 'text',
      text: '您詢問的日期目前皆已約滿，點擊下方查看其他近期空檔',
      size: 'sm',
      color: '#6E615B',
      margin: 'md',
      wrap: true,
    });
  } else if (topSlots.length > 0) {
    const slotPills: LineFlexComponent[] = topSlots.map((slot) => ({
      type: 'box',
      layout: 'horizontal',
      backgroundColor: '#F8EAE6',
      cornerRadius: '8px',
      paddingAll: '8px',
      margin: 'xs',
      contents: [
        {
          type: 'text',
          text: slot.localLabel,
          size: 'sm',
          weight: 'bold',
          color: '#B86B5A',
          align: 'center',
        },
      ],
    }));

    bodyContents.push({
      type: 'box',
      layout: 'vertical',
      margin: 'md',
      spacing: 'xs',
      contents: slotPills,
    });
  }

  bodyContents.push({
    type: 'text',
    text: '點擊下方按鈕直接鎖定時段，免等待回覆',
    size: 'xs',
    color: '#6E615B',
    margin: 'md',
    wrap: true,
  });

  const ctaLabel = isEmpty ? '查看其他可約日期' : '立即線上預約';

  return {
    type: 'flex',
    altText: `${input.tenantName} — ${ctaLabel}`,
    contents: {
      type: 'bubble',
      size: 'kilo',
      header: {
        type: 'box',
        layout: 'horizontal',
        backgroundColor: '#FAF7F4',
        paddingAll: '14px',
        alignItems: 'center',
        contents: [
          {
            type: 'text',
            text: input.tenantName,
            weight: 'bold',
            size: 'sm',
            color: '#2E2421',
            flex: 3,
          },
          {
            type: 'text',
            text: '24H 線上預約',
            size: 'xxs',
            weight: 'bold',
            color: '#B86B5A',
            align: 'end',
            flex: 2,
          },
        ],
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '16px',
        contents: bodyContents,
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '12px',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#B86B5A',
            height: 'md',
            action: {
              type: 'uri',
              label: ctaLabel,
              uri: input.liffUrl,
            },
          },
        ],
      },
    },
  };
}

// ============================================================================
// C-03: Anti-No-Show 24h Reminder Card & Secondary Confirmation (SDD_UI.md §3.3)
// ============================================================================

export interface ReminderConfirmFlexInput {
  readonly bookingId: string;
  readonly customerName: string;
  readonly tenantName: string;
  readonly serviceSummary: string;
  readonly formattedDateTime: string;
  readonly paymentNotice?: string | null;
}

export function buildReminderConfirmFlex(
  input: ReminderConfirmFlexInput,
): LineFlexMessage {
  const bodyContents: LineFlexComponent[] = [
    {
      type: 'text',
      text: `哈囉 ${input.customerName}，提醒您明天有預約喔！`,
      size: 'sm',
      color: '#2E2421',
      wrap: true,
    },
    {
      type: 'text',
      text: input.formattedDateTime,
      size: 'lg',
      weight: 'bold',
      color: '#2E2421',
      margin: 'md',
      wrap: true,
    },
    {
      type: 'text',
      text: `服務項目：${input.serviceSummary}`,
      size: 'sm',
      color: '#6E615B',
      margin: 'sm',
      wrap: true,
    },
    {
      type: 'text',
      text: `店家：${input.tenantName}`,
      size: 'sm',
      color: '#6E615B',
      margin: 'xs',
      wrap: true,
    },
  ];

  if (input.paymentNotice) {
    bodyContents.push({
      type: 'text',
      text: `提醒事項：${input.paymentNotice}`,
      size: 'xs',
      color: '#6E615B',
      margin: 'sm',
      wrap: true,
    });
  }

  bodyContents.push(
    {
      type: 'separator',
      margin: 'md',
      color: '#E7DDD6',
    },
    {
      type: 'text',
      text: '為了保留您的專屬時段，請點擊下方按鈕確認是否準時赴約：',
      size: 'xs',
      color: '#6E615B',
      margin: 'md',
      wrap: true,
    },
  );

  return {
    type: 'flex',
    altText: `明日預約貼心提醒：${input.formattedDateTime} ${input.serviceSummary}`,
    contents: {
      type: 'bubble',
      size: 'kilo',
      header: {
        type: 'box',
        layout: 'horizontal',
        backgroundColor: '#FEF3C7',
        paddingAll: '14px',
        contents: [
          {
            type: 'text',
            text: '明日預約貼心提醒',
            weight: 'bold',
            size: 'md',
            color: '#B45309',
          },
        ],
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '16px',
        contents: bodyContents,
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '12px',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#15803D',
            height: 'md',
            action: {
              type: 'postback',
              label: '準時赴約',
              data: `action=confirm_booking&bookingId=${encodeURIComponent(input.bookingId)}`,
              displayText: '準時赴約',
            },
          },
          {
            type: 'button',
            style: 'secondary',
            color: '#FFEDD5',
            height: 'md',
            action: {
              type: 'postback',
              label: '申請改期 / 取消',
              data: `action=request_change&bookingId=${encodeURIComponent(input.bookingId)}`,
              displayText: '申請改期 / 取消',
            },
          },
        ],
      },
    },
  };
}

/**
 * Secondary confirmation Quick Reply after clicking "申請改期 / 取消" (prevents accidental cancellation).
 * Uses canonical frozen LinePostbackAction values from contracts/api.ts.
 */
export function buildChangeConfirmationQuickReply(
  bookingId: string,
): LineTextMessage {
  const encodedId = encodeURIComponent(bookingId);
  return {
    type: 'text',
    text: '請問您希望更改時間，還是取消本次預約呢？',
    quickReply: {
      items: [
        {
          type: 'action',
          action: {
            type: 'postback',
            label: '申請改期（保留溝通）',
            data: `action=request_reschedule&bookingId=${encodedId}`,
            displayText: '申請改期',
          },
        },
        {
          type: 'action',
          action: {
            type: 'postback',
            label: '確定取消預約',
            data: `action=cancel_booking&bookingId=${encodedId}`,
            displayText: '確定取消預約',
          },
        },
        {
          type: 'action',
          action: {
            type: 'postback',
            label: '點錯了，維持原預約',
            data: `action=keep_booking&bookingId=${encodedId}`,
            displayText: '維持原預約',
          },
        },
      ],
    },
  };
}
