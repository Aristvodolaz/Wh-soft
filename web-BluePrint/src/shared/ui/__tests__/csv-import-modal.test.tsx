import { TextDecoder } from 'util'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CsvImportModal, type CsvRow } from '../csv-import-modal'

Object.assign(globalThis, { TextDecoder })

const choose = (bytes: Uint8Array) => {
  const file = { arrayBuffer: async () => bytes }
  fireEvent.change(screen.getByLabelText('Файл CSV'), { target: { files: [file] } })
}

function setup(importRow: (row: CsvRow) => Promise<unknown>) {
  const props = { onImported: jest.fn(), onClose: jest.fn() }
  render(
    <CsvImportModal
      title="Импорт" headers={['email', 'name', 'password']} hint="" preview={['email', 'name']}
      required={['email', 'name']} importRow={importRow} {...props}
    />,
  )
  return props
}

it('reads a file of Russian Excel: windows-1251 with semicolons', async () => {
  const importRow = jest.fn().mockResolvedValue(undefined)
  const { onImported, onClose } = setup(importRow)
  // «Иван» in windows-1251
  choose(Uint8Array.from([...Buffer.from('email;name\r\na@a.ru;'), 0xc8, 0xe2, 0xe0, 0xed, ...Buffer.from('\r\n')]))
  await screen.findByText('Иван')
  fireEvent.click(screen.getByRole('button', { name: /Импортировать/ }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(importRow).toHaveBeenCalledWith({ email: 'a@a.ru', name: 'Иван' })
  expect(onImported).toHaveBeenCalledTimes(1)
})

it('names the refused line, imports the others and never shows a password', async () => {
  const importRow = jest.fn(async (row: CsvRow) => {
    if (row.email === 'b@a.ru') throw new Error('email занят')
  })
  const { onClose } = setup(importRow)
  choose(Buffer.from('email,name,password\na@a.ru,Анна,secret-1\nb@a.ru,Борис,secret-2\nc@a.ru,Вера,secret-3\n'))
  await screen.findByText('Анна')
  expect(document.body).not.toHaveTextContent('secret')
  fireEvent.click(screen.getByRole('button', { name: /Импортировать/ }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Строка 3, b@a.ru: email занят')
  expect(importRow).toHaveBeenCalledTimes(3)
  expect(document.body).not.toHaveTextContent('secret')
  expect(onClose).not.toHaveBeenCalled()
})

it('a repeated import shows by line what is there already, apart from the errors', async () => {
  const { onClose } = setup(async (row: CsvRow) => {
    if (row.name === 'Борис') throw { isAxiosError: true, response: { status: 409, data: { code: 'ALREADY_EXISTS', message: 'Этот email уже занят в организации' } } }
    if (row.name === 'Вера') throw { isAxiosError: true, response: { status: 409, data: { code: 'PLAN_USER_LIMIT', message: 'Достигнут предел тарифа' } } }
  })
  choose(Buffer.from('email,name\na@a.ru,Анна\nb@a.ru,Борис\nc@a.ru,Вера\n'))
  await screen.findByText('Анна')
  fireEvent.click(screen.getByRole('button', { name: /Импортировать/ }))
  await screen.findByText(/^Уже есть/)
  expect(screen.getByRole('status')).toHaveTextContent('Уже есть, пропущено без изменений: 1Строка 3, b@a.ru: Этот email уже занят в организации')
  expect(screen.getByRole('alert')).toHaveTextContent('Строка 4, c@a.ru: Достигнут предел тарифа')
  expect(screen.getByRole('alert')).not.toHaveTextContent('b@a.ru')
  expect(onClose).not.toHaveBeenCalled()
})

it('finds the columns whatever their case and spaces, and names the unknown ones before the import', async () => {
  const importRow = jest.fn().mockResolvedValue(undefined)
  setup(importRow)
  choose(Buffer.from('E-mail,EMAIL, Na me ,Отдел,\nx,a@a.ru,Анна,Склад,\n'))
  await screen.findByText('Анна')
  expect(screen.getByRole('alert')).toHaveTextContent('Неизвестные столбцы не будут импортированы: E-mail, Отдел')
  expect(importRow).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /Импортировать/ }))
  await waitFor(() => expect(importRow).toHaveBeenCalledWith(expect.objectContaining({ email: 'a@a.ru', name: 'Анна' })))
})
