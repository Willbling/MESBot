// Bundle only the console's chart renderers. The workbench owns the controls and table.
import { Bar } from '@/views/chat/component/charts/Bar.ts'
import { Column } from '@/views/chat/component/charts/Column.ts'
import { Line } from '@/views/chat/component/charts/Line.ts'
import { Pie } from '@/views/chat/component/charts/Pie.ts'

export function plot(container, type, axes, rows, formats, labels) {
  const Renderer = { bar: Bar, column: Column, line: Line, pie: Pie }[type]
  const instance = new Renderer(container)
  instance.showLabel = labels
  instance.init(axes, rows, formats)
  instance.render()
  return instance
}
