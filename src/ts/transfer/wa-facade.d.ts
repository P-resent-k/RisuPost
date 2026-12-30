// The dependency declares the base VFS in its types but omits its JS facade.
declare module '@journeyapps/wa-sqlite/src/FacadeVFS.js' {
    import { Base } from '@journeyapps/wa-sqlite/src/VFS.js'
    export class FacadeVFS extends Base {}
}
