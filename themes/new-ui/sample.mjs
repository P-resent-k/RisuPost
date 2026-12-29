// A fictional conversation and locally drawn portraits for the gallery.
// Runs in the browser via the golden harness, against its temporary database.
export async function loadSample(G) {
    const db = G.db()
    const { createBlankChar, changeChar } = G.g.characters
    const names = ['서하', '해온', '이든', '아르카', '산책하는 고양이', '세레나', '도윤', '이솔']
    const minutes = [1, 4, 32, 65, 150, 600, 1850, 3220]
    const snapshots = [
        null,
        ['파도 소리를 담은 편지', '편지는 잘 받았어?'],
        ['두 번째 일출', '지금 출발하면 딱 맞을 거야.'],
        ['물 속의 도서관', '돌아오면 읽어 줄게요.'],
        ['지붕 위의 산책', '냐아옹.'],
        ['유성우가 쏟아진 날', '오늘 밤은 구름 한 점 없어.'],
        ['소란스러운 오후', '모두 여기로 모이자.'],
        ['어느 숲의 입구', '초록색 문 앞에서 기다릴게.'],
    ]
    const skies = [
        ['#081937', '#665a96', '#F59381'], ['#905765', '#F3AE92', '#FFDC9B'],
        ['#257D95', '#82C3B4', '#F8F8CE'], ['#543b84', '#bd87ba', '#e7ccd2'],
        ['#eaac52', '#f7cd93', '#faebc3'], ['#243358', '#42749a', '#7ca59e'],
        ['#273856', '#7ba4ab', '#c4d4cc'], ['#425442', '#afc38a', '#edd3a0'],
        ['#5a93a0', '#9cd1c4', '#fbd38d'],
    ]

    async function portrait(i) {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 160
        const g = canvas.getContext('2d')
        const gradient = g.createLinearGradient(0, 0, 0, 145)
        skies[i].forEach((v, j) => gradient.addColorStop(j / 2, v))
        g.fillStyle = gradient
        g.fillRect(0, 0, 160, 160)
        function shape(d, fill) {
            g.fillStyle = fill
            g.fill(new Path2D(d))
        }
        function dot(x, y, radius, fill) {
            g.fillStyle = fill
            g.beginPath()
            g.arc(x, y, radius, 0, Math.PI * 2)
            g.fill()
        }
        if (i === 0) {
            for (let n = 0; n < 25; n++) dot((n * 23 + 10) % 160, (n * 71 + 10) % 81, n % 2 + 1.3, '#fff9d1')
            dot(111, 45, 18, '#fff1b3')
            shape('M0 103 Q75 93 160 102 L160 160 L0 160Z', '#27537c')
            shape('M0 130Q40 103 110 129L160 141V160H0Z', '#111f36')
            shape('M51 58H73L82 122H42Z', '#fff1cb')
            shape('M48 76H76L78 87H46ZM44 101H79L81 112H43ZM39 43L62 24L84 43Z', '#f4554d')
            shape('M43 43H80V61H43Z', '#293553')
            shape('M49 45H74V56H49Z', '#ffda78')
        } else if (i === 4) {
            shape('M32 91L35 38L64 60Q80 56 96 60L125 38L129 94Q129 135 81 135T32 91Z', '#b76239')
            dot(58, 90, 5, '#24172a')
            dot(101, 90, 5, '#24172a')
            shape('M72 102H88L80 110Z', '#fce4cd')
        } else {
            dot(98 - (i % 3) * 19, 61, 25, '#fff7d2')
            shape('M0 114L50 56L115 126L146 97L160 111V160H0Z', skies[i][0])
            shape('M0 130Q40 126 87 95Q120 70 160 89V160H0Z', '#1b3148')
            shape('M0 135Q72 100 160 143V160H0Z', skies[i][1])
            shape('M22 56L31 52L39 57L48 52L42 60L39 63Z', '#fff8d4')
        }
        const blob = await new Promise(resolve => canvas.toBlob(resolve))
        return G.g.globalApi.saveAsset(new Uint8Array(await blob.arrayBuffer()))
    }

    db.language = 'ko'
    db.hideAllImages = false
    db.username = '윤슬'
    db.userIcon = await portrait(8)
    const persona = db.personas[db.selectedPersona]
    if (persona) Object.assign(persona, { name: db.username, icon: db.userIcon })

    const first = db.characters.length
    const characters = []
    for (const [i, name] of names.entries()) {
        const char = createBlankChar()
        char.name = name
        char.image = await portrait(i)
        char.lastInteraction = Date.now() - minutes[i] * 60000
        if (snapshots[i]) {
            const [title, data] = snapshots[i]
            char.chats[0].name = title
            char.chats[0].message = [{
                role: 'char', data, chatId: crypto.randomUUID(),
                time: new Date(Date.now() - 86400000).setHours(20, 30 - minutes[i], 0, 0),
            }]
        }
        characters.push(char)
    }
    const lead = characters[0]
    lead.firstMessage = '*방파제 끝에 앉은 서하가 손을 흔들었다.*\n\n"오늘은 저 너머까지 보여. 망원경 가져왔어?"'
    const lines = [
        '여기서 기다리면 정말 그 배가 돌아올까?',
        '*서하가 바람에 풀린 지도를 손끝으로 꾹 눌렀다.*\n\n"저기, 등대 바로 옆을 봐. 어제까지 없던 불빛이 하나 더 보이지 않아?"',
        '보인다. 짧게 두 번, 길게 한 번. 우리만 아는 신호잖아.',
        '*파도가 돌계단에 부딪혔다. 서하는 가방에서 작은 황동 거울을 꺼내 내 손에 쥐여 주었다.*\n\n"그럼 이번엔 네가 답해 줄래?"',
    ]
    lead.chats[0].name = '불빛이 닿는 곳'
    lead.chats[0].message = lines.map((data, i) => ({
        role: i % 2 ? 'char' : 'user', data, chatId: crypto.randomUUID(), time: new Date(Date.now() - 86400000).setHours(20, 26 + i, 0, 0),
    }))
    for (const name of ['지도 밖의 섬', '오래된 조난 신호', '항구에서 만난 밤', '파란 유리병']) {
        lead.chats.push({ ...createBlankChar().chats[0], name })
    }
    db.characters.push(...characters)
    db.characterOrder = characters.map(c => c.chaId)
    changeChar(first)
}
