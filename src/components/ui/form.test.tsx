// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useForm } from 'react-hook-form'
import { afterEach, expect, it } from 'vitest'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'

afterEach(cleanup)

function Sample({ help }: { help: boolean }) {
  const form = useForm({ defaultValues: { secret: '' } })
  return (
    <Form {...form}>
      <FormField
        control={form.control}
        name="secret"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Key</FormLabel>
            <div>
              <FormControl>
                <Input type="password" {...field} />
              </FormControl>
            </div>
            {help && <FormDescription>Use your key.</FormDescription>}
            {help && <FormDescription>Keep it private.</FormDescription>}
            <FormMessage />
          </FormItem>
        )}
      />
      <button type="button" onClick={() => form.setError('secret', { message: 'Key required.' })}>
        Validate
      </button>
      <button type="button" onClick={() => form.clearErrors()}>
        Reset
      </button>
    </Form>
  )
}

it('describes the input with only the mounted hints and error, each exactly once', () => {
  const { rerender } = render(<Sample help />)
  const input = screen.getByLabelText('Key')
  expect(input.tagName).toBe('INPUT')
  expect(input).toHaveAccessibleDescription('Use your key. Keep it private.')
  fireEvent.click(screen.getByRole('button', { name: 'Validate' }))
  expect(input).toBeInvalid()
  expect(screen.getByRole('alert')).toHaveTextContent('Key required.')
  expect(input).toHaveAccessibleDescription('Use your key. Keep it private. Key required.')
  rerender(<Sample help={false} />)
  expect(input).toHaveAccessibleDescription('Key required.')
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  expect(input).toBeValid()
  expect(input).not.toHaveAttribute('aria-describedby')
})
