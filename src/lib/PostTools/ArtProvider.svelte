<script lang="ts">
    import { Settings2Icon } from '@lucide/svelte'
    import { DBState } from 'src/ts/stores.svelte'
    import { artSupport, providers } from 'src/ts/postTools/illustrations'
    import { isNaiV5, preciseSupported } from 'src/ts/postTools/artReference'
    import { supportsPortraits } from 'src/ts/postTools/artCast'

    let { openProviderDetails }: { openProviderDetails: () => void } = $props()
    const lang = $derived(DBState.db.language)
    const t = (a: string, b: string) => lang === 'ko' ? a : b
    const tx = (k: string, en: string, ja: string, zh: string) =>
        lang === 'ko' ? k : lang === 'ja' ? ja : (lang === 'cn' || lang === 'zh-Hant') ? zh : en
    const provider = $derived(DBState.db.sdProvider || '')
    const support = $derived(artSupport(provider))
    const v5 = $derived(isNaiV5(DBState.db.NAIImgModel))
    const models = [
        ['nai-diffusion-5-full','V5 Full'], ['nai-diffusion-5-curated','V5 Curated'],
        ['nai-diffusion-4-5-full','V4.5 Full'], ['nai-diffusion-4-5-curated','V4.5 Curated'],
        ['nai-diffusion-4-full','V4 Full'], ['nai-diffusion-4-curated-preview','V4 Curated'],
        ['nai-diffusion-3','V3'], ['nai-diffusion-furry-3','Furry V3'], ['nai-diffusion-2','V2'],
    ]
    const separate = $derived(supportsPortraits(provider, DBState.db.NAIImgModel))
</script>

{#snippet numberField(title: string, value: number, change: (value: number) => void, max: number, min = 0, step = 1)}
    <label>{title}
        <input type="number" {value} {min} {max} {step} onchange={e => {
            const input = e.currentTarget
            if (!input.validity.valid || !Number.isFinite(input.valueAsNumber)) input.value = String(value)
            else change(input.valueAsNumber)
        }}/>
    </label>
{/snippet}

<div class="vflow provider">
    <div class="line spread">
        <div class="flexible">
            <h3>{tx('이미지 제공자','Image provider','画像プロバイダー','图像提供商')}</h3>
            <p class="sub">{t('내장 삽화와 일반 이미지 생성에 함께 적용됩니다.', 'These settings apply to illustrations and regular image generation.')}</p>
        </div>
        <select bind:value={DBState.db.sdProvider} aria-label={t('이미지 제공자','Image provider')}>
            <option value="">{tx('미설정','Not configured','未設定','未配置')}</option>
            {#each Object.entries(providers) as [id,label]}
                {#if id !== 'comfy' || provider === 'comfy'}
                    <option value={id}>{label}</option>
                {/if}
            {/each}
        </select>
    </div>
    {#if provider}
        <div class="line capabilities">
            {#each [
                [support.seed,t('시드','Seed')], [support.shape,t('비율','Orientation')],
                [support.negative,t('제외 요소','Negative prompt')], [support.reference,t('참조 그림','Reference')],
                [support.sampling,t('샘플링','Sampling')], [separate,t('인물별 프롬프트','Character prompts')],
                [provider === 'novelai' && preciseSupported(DBState.db.NAIImgModel), t('캐릭터 참조','Character reference')]
            ] as feature}
                {#if feature[0]}<span>{feature[1]}</span>{/if}
            {/each}
        </div>
        {#if provider === 'novelai'}
            <div class="line spread">
                <div class="flexible">
                    <h4>{t('NovelAI 모델','NovelAI model')}</h4>
                    <p class="sub">{t('인물별 프롬프트와 참조 이미지는 등장인물 탭에서 설정합니다.', 'Configure character prompts and reference images in Cast.')}</p>
                </div>
                <select bind:value={DBState.db.NAIImgModel} aria-label={t('NovelAI 모델','NovelAI model')}>
                    {#if !models.some(([id]) => id === DBState.db.NAIImgModel)}
                        <option value={DBState.db.NAIImgModel}>{DBState.db.NAIImgModel || t('미설정','Not configured')}</option>
                    {/if}
                    {#each models as [id, label]}
                        <option value={id}>NovelAI {label}</option>
                    {/each}
                </select>
            </div>
            <div class="numbers">
                {@render numberField(t('너비','Width'), DBState.db.NAIImgConfig.width, v => DBState.db.NAIImgConfig.width = v, 2048, 64)}
                {@render numberField(t('높이','Height'), DBState.db.NAIImgConfig.height, v => DBState.db.NAIImgConfig.height = v, 2048, 64)}
                {@render numberField(t('단계 수','Steps'), DBState.db.NAIImgConfig.steps, v => DBState.db.NAIImgConfig.steps = v, 100, 1)}
                {@render numberField(t('강도','Guidance'), DBState.db.NAIImgConfig.scale, v => DBState.db.NAIImgConfig.scale = v, v5 ? 10 : 30, v5 ? 0.1 : 0, 0.1)}
            </div>
        {:else if provider === 'webui' || provider === 'fal'}
            <div class="numbers">
                {@render numberField(t('너비','Width'), DBState.db.sdConfig.width, v => DBState.db.sdConfig.width = v, 2048, 64)}
                {@render numberField(t('높이','Height'), DBState.db.sdConfig.height, v => DBState.db.sdConfig.height = v, 2048, 64)}
                {#if provider === 'webui'}
                    {@render numberField(t('단계 수','Steps'), DBState.db.sdSteps, v => DBState.db.sdSteps = v, 100, 1)}
                    {@render numberField(t('강도','Guidance'), DBState.db.sdCFG, v => DBState.db.sdCFG = v, 30, 0, 0.1)}
                {/if}
            </div>
        {/if}
    {/if}
    <div class="line spread provider-actions">
        <p class="sub flexible">{tx('API 키, 모델, 주소와 참조 이미지는 상세 설정에서 변경합니다.', 'Manage API keys, models, endpoints and references in provider details.', 'APIキーやモデル、参照画像は詳細設定から変更できます。', '在详细设置中配置 API 密钥、模型、端点和参考图。')}</p>
        <button onclick={openProviderDetails}><Settings2Icon size={15}/>{tx('상세 설정 열기', 'Provider details', '詳細設定を開く', '打开详细设置')}</button>
    </div>
</div>

<style>
    .provider { container-type:inline-size }
    .provider .line select { width:min(215px,100%) }
    .provider-actions { border-top:1px solid var(--edge); padding-top:16px; margin-top:6px }
    .capabilities span { background:var(--tint); color:var(--accent-ink); padding:4px 9px; font-size:12px; border-radius:6px }
    .numbers { display:grid; gap:12px; grid-template-columns:repeat(4,minmax(0,1fr)) }
    @container(max-width:620px) { .numbers { grid-template-columns:repeat(2,minmax(0,1fr)) } }
    @container(max-width:400px) { .provider .line select { width:100% } }
</style>
