/** Run by check:ai as a second process: queues a 3D job and waits to be killed, as Artex closing mid-job would. */
export {}
const { queue } = await import('../src/queue.ts')
const { Project } = await import('../src/project.ts')
const { run3dText } = await import('../src/model3d.ts')
run3dText(Project.get(process.argv[2]!), 'made across a restart')
setInterval(() => queue.idle(), 1000)
