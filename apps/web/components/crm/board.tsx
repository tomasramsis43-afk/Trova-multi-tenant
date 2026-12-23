'use client';

import Link from 'next/link';
import { useState, type DragEvent } from 'react';
import { Icon } from '../icon';
import { useMoney } from '../sales/common';
import { ACTIVITY, dueText, type LeadList, type LeadRow, type Stage } from './data';
import { tr } from '../../lib/i18n';

const DRAG = 'application/x-trova-lead';

/** A column per stage. Cards are dragged between them, or moved from the card's own page. */
export function Board({
  stages,
  list,
  ownerName,
  onMove,
}: {
  stages: Stage[];
  list: LeadList;
  ownerName: (id: string | null) => string;
  /** Left out when the user may only look. */
  onMove?: (lead: LeadRow, stageId: string) => void;
}) {
  const { currency, money } = useMoney();
  const [over, setOver] = useState<string | null>(null);

  const target = (stageId: string) =>
    onMove
      ? {
          onDragOver: (e: DragEvent) => {
            if (!e.dataTransfer.types.includes(DRAG)) return;
            e.preventDefault();
            setOver(stageId);
          },
          onDragLeave: (e: DragEvent) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
          },
          onDrop: (e: DragEvent) => {
            e.preventDefault();
            setOver(null);
            const lead = list.rows.find((r) => r.id === e.dataTransfer.getData(DRAG));
            if (lead && lead.stageId !== stageId) onMove(lead, stageId);
          },
        }
      : {};

  return (
    <div className="t-board">
      {stages.map((s) => {
        const total = list.totals.find((t) => t.stageId === s.id);
        return (
          <section
            key={s.id}
            className="t-board-col"
            aria-label={s.name}
            data-over={over === s.id || undefined}
            {...target(s.id)}
          >
            <header className="t-board-h">
              <h2>{s.name}</h2>
              <span className="t-num t-muted">{total?.count ?? 0}</span>
              {total && total.value !== '0' ? (
                <span className="t-push t-muted">
                  <span className="t-num">{money(total.value)}</span> {currency}
                </span>
              ) : null}
            </header>
            {list.rows
              .filter((r) => r.stageId === s.id)
              .map((r) => (
                <LeadCard key={r.id} lead={r} owner={ownerName(r.ownerId)} draggable={!!onMove} />
              ))}
          </section>
        );
      })}
    </div>
  );
}

function LeadCard({
  lead,
  owner,
  draggable,
}: {
  lead: LeadRow;
  owner: string;
  draggable: boolean;
}) {
  const { money } = useMoney();
  const due = lead.next ? dueText(lead.next.dueDate) : null;
  return (
    <Link
      href={`/crm/${lead.id}`}
      className="t-lead"
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG, lead.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      <b>{lead.title}</b>
      {lead.contactName ? <span className="t-muted">{lead.contactName}</span> : null}
      <span className="t-row">
        {lead.expectedValue ? <span className="t-num">{money(lead.expectedValue)}</span> : null}
        <span className="t-lead-owner t-push">{owner}</span>
      </span>
      {due && lead.next ? (
        <span className={`t-lead-next ${due.tone}`}>
          <Icon name={ACTIVITY[lead.next.kind].icon} size={14} />
          {tr(ACTIVITY[lead.next.kind].text)} {due.text}
        </span>
      ) : (
        <span className="t-lead-next">{tr('بدون متابعة قادمة')}</span>
      )}
    </Link>
  );
}
