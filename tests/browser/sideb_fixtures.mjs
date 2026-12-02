/** Start at the intended content node while exercising the real saved-session UI. */
export async function openSideBNode(page, levelId, sectionName, nodeId) {
  return page.evaluate(async ({ levelId, sectionName, nodeId }) => {
    const { lookupLevel } = await import('./src/sideb_content.js');
    const { createBSession, levelForAttempt, levelSections, saveBResume } = await import('./src/sideb_engine.js');
    const level = lookupLevel(levelId);
    const materialized = levelForAttempt(level);
    const section = levelSections(materialized).indexOf(sectionName);
    const nodes = materialized.sections[sectionName] || [];
    const nodeIndex = typeof nodeId === 'number' ? nodeId : nodes.findIndex((node) => node.id.split(/[~#]/)[0] === nodeId);
    if (section < 0 || !nodes[nodeIndex]) throw new Error(`Missing ${levelId}/${sectionName}/${nodeId}`);
    const session = createBSession(level, { startSection: section });
    session.node = nodeIndex;
    saveBResume({ levelId, session });
    document.querySelector('#panel-learn-body').openUnit('b:' + levelId);
    return nodes[nodeIndex];
  }, { levelId, sectionName, nodeId });
}
