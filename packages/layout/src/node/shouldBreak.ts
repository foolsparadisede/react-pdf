import { SafeNode } from '../types';
import getWrap from './getWrap';
import isFixed from './isFixed';

const getBreak = (node: SafeNode) =>
  'break' in node.props ? node.props.break : false;

const getMinPresenceAhead = (node: SafeNode) =>
  'minPresenceAhead' in node.props ? node.props.minPresenceAhead : 0;

const shouldBreak = (child: SafeNode, remainingSpace: number) => {
  if (isFixed(child)) return false;

  const shouldSplit = remainingSpace < child.box.height;
  const canWrap = getWrap(child);

  return (
    getBreak(child) ||
    (shouldSplit && !canWrap) ||
    getMinPresenceAhead(child) > remainingSpace
  );
};

export default shouldBreak;
