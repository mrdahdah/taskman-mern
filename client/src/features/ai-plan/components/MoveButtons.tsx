import { ChevronDown, ChevronUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { moveKey, refocusMove, type MoveDirection } from '@/lib/moveFocus';

interface MoveButtonsProps {
  /** Names what moves ("Pay by card"); used in the buttons' labels. */
  name: string;
  isFirst: boolean;
  isLast: boolean;
  onMove: (direction: -1 | 1) => void;
  /** Stable id of what moves, so focus can follow it after the list reorders. */
  moveId: string;
  /** Its id once moved, when the id is a position (a sprint or subtask index); defaults to `moveId`. */
  movedId?: (direction: MoveDirection) => string;
  className?: string;
}

/** Move up / Move down icon buttons, disabled at the ends of the list. */
export const MoveButtons = ({ name, isFirst, isLast, onMove, moveId, movedId, className }: MoveButtonsProps) => {
  const { t } = useTranslation('aiPlan');
  const move = (direction: MoveDirection) => {
    onMove(direction);
    refocusMove(movedId ? movedId(direction) : moveId, direction);
  };
  return (
    <div className={className ?? 'flex shrink-0 items-center'}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t('move.up', { name })}
        disabled={isFirst}
        onClick={() => move(-1)}
        data-move-key={moveKey(moveId, -1)}
        className="size-10 text-text-subtle md:size-9"
      >
        <ChevronUp aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={t('move.down', { name })}
        disabled={isLast}
        onClick={() => move(1)}
        data-move-key={moveKey(moveId, 1)}
        className="size-10 text-text-subtle md:size-9"
      >
        <ChevronDown aria-hidden />
      </Button>
    </div>
  );
};
