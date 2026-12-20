// Access the live instance without exposing debug globals in the shipped game.
export function currentGame() {
  const root = document.getElementById('root')
  const key = Object.keys(root).find(name => name.startsWith('__reactContainer'))
  function findGame(node) {
    if (!node) return
    for (let hook = node.memoizedState; hook; hook = hook.next) {
      const game = hook.memoizedState?.current
      if (game?.ragdoll && game?.city?.destruction) return game
    }
    return findGame(node.child) || findGame(node.sibling)
  }
  const game = findGame(root[key]?.stateNode.current)
  if (!game) throw Error('Game instance missing. Wait for the loading screen to close.')
  return game
}
