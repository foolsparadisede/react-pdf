import * as P from '@react-pdf/primitives';
import { castArray, compose, omit } from '@react-pdf/fns';
import FontStore from '@react-pdf/font';

import isFixed from '../node/isFixed';
import splitText from '../text/splitText';
import splitNode from '../node/splitNode';
import canNodeWrap from '../node/getWrap';
import getContentArea from '../page/getContentArea';
import shouldNodeBreak from '../node/shouldBreak';
import resolveTextLayout from './resolveTextLayout';
import resolveFloats from './resolveFloats';
import resolveInheritance from './resolveInheritance';
import { resolvePageDimensions } from './resolveDimensions';
import {
  DynamicPageProps,
  SafeDocumentNode,
  SafeLinkNode,
  SafeNode,
  SafePageNode,
  SafeTextNode,
  SafeViewNode,
  YogaInstance,
} from '../types';

const isText = (node: SafeNode): node is SafeTextNode => node.type === P.Text;

const assingChildren = <T>(children: SafeNode[], node: T): T =>
  Object.assign({}, node, { children });

const allFixed = (nodes: SafeNode[]) => nodes.every(isFixed);

const isDynamic = (
  node: SafeNode,
): node is SafeLinkNode | SafeTextNode | SafeViewNode => {
  return node.props && 'render' in node.props && !!node.props.render;
};

// Styles are already resolved before pagination, so they are not resolved again
// here. Running resolvePageStyles a second time would e.g. multiply relative
// line heights by the font size twice.
const relayoutPage = compose(
  resolveTextLayout,
  resolveFloats,
  resolvePageDimensions,
  resolveInheritance,
);

const warnUnavailableSpace = (node: SafeNode) => {
  console.warn(
    `Node of type ${node.type} can't wrap between pages and it's bigger than available page height`,
  );
};

const splitNodes = (height: number, contentArea: number, nodes: SafeNode[]) => {
  const currentChildren: SafeNode[] = [];
  const nextChildren: SafeNode[] = [];

  const fixedNodes = nodes.filter(isFixed);
  const fixedNodesHeight = fixedNodes.reduce(
    (acc, node) =>
      node.box.height +
      (+node.box.marginBottom || 0) +
      (+node.box.marginTop || 0) +
      acc,
    0,
  );

  let remainingSpace = height - fixedNodesHeight;

  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];
    const futureNodes = nodes.slice(i + 1);
    const futureFixedNodes = futureNodes.filter(isFixed);

    if (isFixed(child)) {
      nextChildren.push(child);
      currentChildren.push(child);
      continue;
    }

    remainingSpace -= child.box.marginTop;
    remainingSpace -= child.box.marginBottom;

    if (shouldNodeBreak(child, remainingSpace)) {
      const box = Object.assign({}, child.box, { top: 0 });
      const props = Object.assign({}, child.props, {
        wrap: true,
        break: false,
      });
      const next = Object.assign({}, child, { box, props });

      currentChildren.push(...futureFixedNodes);
      nextChildren.push(next, ...futureNodes);
      break;
    }

    if (remainingSpace >= child.box.height) {
      currentChildren.push(child);
      remainingSpace -= child.box.height;
      continue;
    }

    if (canNodeWrap(child)) {
      const [currentChild, nextChild] = split(
        child,
        remainingSpace,
        contentArea,
      );

      if (currentChild) currentChildren.push(currentChild);
      if (nextChild) nextChildren.push(nextChild);

      currentChildren.push(...futureFixedNodes);
      nextChildren.push(...futureNodes);

      break;
    }

    if (child.box.height > contentArea) {
      warnUnavailableSpace(child);
      continue;
    }

    nextChildren.push(child);
  }

  return [currentChildren, nextChildren];
};

const splitView = (node: SafeNode, height: number, contentArea: number) => {
  const [currentNode, nextNode] = splitNode(node, height);
  const [currentChilds, nextChildren] = splitNodes(
    height -
      currentNode.box.paddingBottom -
      currentNode.box.paddingTop -
      currentNode.box.borderTopWidth -
      currentNode.box.borderBottomWidth,
    contentArea,
    node.children || [],
  );

  return [
    assingChildren(currentChilds, currentNode),
    assingChildren(nextChildren, nextNode),
  ];
};

const split = (node: SafeNode, height: number, contentArea: number) =>
  isText(node) ? splitText(node, height) : splitView(node, height, contentArea);

const shouldResolveDynamicNodes = (node: SafeNode) => {
  const children = node.children || [];
  return isDynamic(node) || children.some(shouldResolveDynamicNodes);
};

const resolveDynamicNodes = (props: DynamicPageProps, node: SafeNode) => {
  const isNodeDynamic = isDynamic(node);

  // Call render prop on dynamic nodes and append result to children
  const resolveChildren = (children = []) => {
    if (isNodeDynamic) {
      const res = node.props.render(props);
      return castArray(res)
        .filter(Boolean)
        .map((n) => resolveDynamicNodes(props, n));
    }

    return children.map((c) => resolveDynamicNodes(props, c));
  };

  // We reset dynamic text box so it can be computed again later on. A text that
  // only contains dynamic nested texts needs it too, as its lines were measured
  // before the nested render props ran.
  const resetText = isText(node) && shouldResolveDynamicNodes(node);
  const box = resetText ? { ...node.box, height: 0 } : node.box;

  const children = resolveChildren(node.children);

  // @ts-expect-error handle text here specifically
  const lines = isNodeDynamic || resetText ? null : node.lines;

  return Object.assign({}, node, { box, lines, children });
};

const resolveDynamicPage = (
  props: DynamicPageProps,
  page: SafePageNode,
  fontStore: FontStore,
  yoga: YogaInstance,
) => {
  if (shouldResolveDynamicNodes(page)) {
    const resolvedPage = resolveDynamicNodes(props, page);
    return relayoutPage(resolvedPage, fontStore, yoga);
  }

  return page;
};

const splitPage = (
  page: SafePageNode,
  pageNumber: number,
  fontStore: FontStore,
  yoga: YogaInstance,
): SafePageNode[] => {
  const contentArea = getContentArea(page);
  const dynamicPage = resolveDynamicPage({ pageNumber }, page, fontStore, yoga);
  const height = page.style.height;

  const [currentChilds, nextChilds] = splitNodes(
    contentArea,
    contentArea,
    dynamicPage.children,
  );

  const relayout = (node: SafePageNode): SafePageNode =>
    relayoutPage(node, fontStore, yoga) as SafePageNode;

  const currentBox = { ...page.box, height };
  const currentPage = relayout(
    Object.assign({}, page, { box: currentBox, children: currentChilds }),
  );

  if (nextChilds.length === 0 || allFixed(nextChilds))
    return [currentPage, null];

  const nextBox = omit('height', page.box);
  const nextProps = omit('bookmark', page.props);

  const nextPage = relayout(
    Object.assign({}, page, {
      props: nextProps,
      box: nextBox,
      children: nextChilds,
    }),
  );

  return [currentPage, nextPage];
};

const resolvePageIndices = (fontStore, yoga, page, pageNumber, pages) => {
  const totalPages = pages.length;

  const props = {
    totalPages,
    pageNumber: pageNumber + 1,
    subPageNumber: page.subPageNumber + 1,
    subPageTotalPages: page.subPageTotalPages,
  };

  return resolveDynamicPage(props, page, fontStore, yoga);
};

const assocSubPageData = (subpages) => {
  return subpages.map((page, i) => ({
    ...page,
    subPageNumber: i,
    subPageTotalPages: subpages.length,
  }));
};

const dissocSubPageData = (page) => {
  return omit(['subPageNumber', 'subPageTotalPages'], page);
};

const paginate = (
  page: SafePageNode,
  pageNumber: number,
  fontStore: FontStore,
  yoga: YogaInstance,
) => {
  if (!page) return [];

  if (page.props?.wrap === false) return [page];

  let splittedPage = splitPage(page, pageNumber, fontStore, yoga);

  const pages = [splittedPage[0]];
  let nextPage = splittedPage[1];

  while (nextPage !== null) {
    splittedPage = splitPage(
      nextPage,
      pageNumber + pages.length,
      fontStore,
      yoga,
    );

    pages.push(splittedPage[0]);
    nextPage = splittedPage[1];
  }

  return pages;
};

/**
 * Performs pagination. This is the step responsible of breaking the whole document
 * into pages following pagiation rules, such as `fixed`, `break` and dynamic nodes.
 *
 * @param root - Document node
 * @param fontStore - Font store
 * @returns Layout node
 */
const resolvePagination = (
  root: SafeDocumentNode,
  fontStore: FontStore,
): SafeDocumentNode => {
  let pages = [];
  let pageNumber = 1;

  for (let i = 0; i < root.children.length; i += 1) {
    const page = root.children[i];
    let subpages = paginate(page, pageNumber, fontStore, root.yoga);

    subpages = assocSubPageData(subpages);
    pageNumber += subpages.length;
    pages = pages.concat(subpages);
  }

  pages = pages.map((...args) =>
    dissocSubPageData(resolvePageIndices(fontStore, root.yoga, ...args)),
  );

  return assingChildren(pages, root);
};

export default resolvePagination;
