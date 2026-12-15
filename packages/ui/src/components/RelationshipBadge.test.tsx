/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RelationshipBadge } from './RelationshipBadge';

afterEach(cleanup);

describe('RelationshipBadge', () => {
  it('distinguishes unresolved vs resolved blocked_by badges', () => {
    const { rerender } = render(
      <RelationshipBadge
        displayType="blocked_by"
        relatedIssueDisplayId="BOTT-16"
        relatedIssueStatusName="Todo"
        isResolved={false}
        compact
      />
    );
    expect(screen.getByText('Chờ BOTT-16 · Todo')).toBeTruthy();

    rerender(
      <RelationshipBadge
        displayType="blocked_by"
        relatedIssueDisplayId="BOTT-16"
        relatedIssueStatusName="Done"
        isResolved
        compact
      />
    );
    expect(screen.getByText('BOTT-16 ✓')).toBeTruthy();
  });

  it('uses distinct amber styling and label for outgoing blocks badges', () => {
    render(
      <RelationshipBadge
        displayType="blocks"
        relatedIssueDisplayId="BOTT-26"
        compact
      />
    );
    const label = screen.getByText('Mở khóa BOTT-26');
    expect(label.parentElement?.className).toContain('text-amber-300');
  });

  it('stops propagation when clicked inside a parent card', () => {
    const cardClick = vi.fn();
    const badgeClick = vi.fn();
    render(
      <div onClick={cardClick}>
        <RelationshipBadge
          displayType="blocked_by"
          relatedIssueDisplayId="BOTT-16"
          onClick={badgeClick}
          compact
        />
      </div>
    );

    const button = screen.getByRole('button', { name: 'Chờ BOTT-16' });
    fireEvent.click(button);
    expect(badgeClick).toHaveBeenCalledOnce();
    expect(cardClick).not.toHaveBeenCalled();
  });
});
