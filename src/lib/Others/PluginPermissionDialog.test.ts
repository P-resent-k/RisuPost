import { expect, it, vi } from 'vitest'
import { mount, tick, unmount } from 'svelte'
import { language } from 'src/lang'
import { languageKorean } from 'src/lang/ko'
import { languageEnglish } from 'src/lang/en'
import { getPluginPermissionKey, pluginPermissions, type PluginPermissionPrompt } from 'src/ts/plugins/apiV3/pluginPermissionCache'
import PluginPermissionDialog from './PluginPermissionDialog.svelte'

it('offers all V3 permissions with independent, labeled controls', async () => {
    const items = pluginPermissions.map(permission => ({
        key: getPluginPermissionKey('test-script', permission),
        pluginName: 'Permission test', scriptHash: 'test-script', permission,
    }))
    const prompt: PluginPermissionPrompt = {
        items: () => items, subscribe: () => () => {}, signal: new AbortController().signal,
    }
    const target = document.createElement('div')
    document.body.appendChild(target)
    const onDone = vi.fn()
    const dialog = mount(PluginPermissionDialog, { target, props: { prompt, onDone } })
    try {
        await tick()
        const panel = document.querySelector('.plugin-permission-dialog')!
        expect(panel.querySelectorAll('input[type=checkbox]')).toHaveLength(9)
        for (const { permission } of items) {
            for (const locale of [languageKorean, languageEnglish]) {
                expect(locale.pluginPermissionDialog.names[permission]).toBeTruthy()
                expect(locale.pluginPermissionDialog.descs[permission]).toBeTruthy()
            }
            const input = panel.querySelector<HTMLInputElement>(`[data-permission="${permission}"] input`)!
            expect(input.closest('label')?.textContent).toContain(language.pluginPermissionDialog.names[permission])
            const description = document.getElementById(input.getAttribute('aria-describedby')!)
            expect(description?.textContent).toContain(language.pluginPermissionDialog.descs[permission])
            if (permission === 'dbWrite' || permission === 'embedding') input.click()
        }
        await tick()
        expect(panel.textContent).toContain('7/9')
        const buttons = [...panel.querySelectorAll('button')]
        buttons.find(b => b.textContent?.trim() === language.pluginPermissionDialog.allowSelected)!.click()
        expect(onDone).toHaveBeenCalledExactlyOnceWith(Object.fromEntries(
            items.map(({ key, permission }) => [key, !['dbWrite', 'embedding'].includes(permission)]),
        ))
    } finally {
        await unmount(dialog)
        target.remove()
    }
})
