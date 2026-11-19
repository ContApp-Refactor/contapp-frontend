import { AsyncPipe, CommonModule, DatePipe } from '@angular/common';
import { Component, OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { catchError, Observable, of } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { TableModule } from 'primeng/table';
import { TagModule } from 'primeng/tag';
import { DialogModule } from 'primeng/dialog';
import { FormsModule } from '@angular/forms';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { MessageService } from 'primeng/api';
import { ToastModule } from 'primeng/toast';
import { AccountingNoteResponse } from '../../Models/accounting-note.models';
import { LocalStorageMethods } from '../../../../Shared/Methods/local-storage.method';
import { AccountingNoteService } from '../../Services/accounting-note.service';
import { ManualEntryEventsService } from '../../Services/manual-entry-events.service';
import { accountingErrorMessage } from '../../Services/accounting-error-message';

@Component({
  selector: 'app-manual-entry-list',
  standalone: true,
  imports: [CommonModule, AsyncPipe, DatePipe, FormsModule, TableModule, ButtonModule, TagModule, DialogModule, InputTextModule, SelectModule, RouterLink, ToastModule],
  templateUrl: './manual-entry-list.component.html',
  styleUrls: ['./manual-entry-list.component.css'],
})
export class ManualEntryListComponent implements OnInit {
  notes$!: Observable<AccountingNoteResponse[]>;
  readonly postingNoteIds = new Set<number>();
  searchText = '';
  filterStatus = '';
  filterOrigin = '';
  dateFrom = '';
  dateTo = '';
  detailVisible = false;
  selectedNote: AccountingNoteResponse | null = null;
  readonly statusOptions = [
    { label: 'Todos los estados', value: '' },
    { label: 'Borrador', value: 'DRAFT' },
    { label: 'Contabilizada', value: 'POSTED' },
    { label: 'Anulada', value: 'ANNULLED' },
  ];
  readonly originOptions = [
    { label: 'Todos los orígenes', value: '' },
    { label: 'Manual', value: 'contapp-frontend' },
    { label: 'Facturación', value: 'billing' },
    { label: 'Cartera', value: 'portfolio' },
    { label: 'Otros automáticos', value: '__AUTOMATIC__' },
  ];

  constructor(
    private readonly noteService: AccountingNoteService,
    private readonly events: ManualEntryEventsService,
    private readonly router: Router,
    private readonly localStorage: LocalStorageMethods,
    private readonly messages: MessageService,
  ) {}

  ngOnInit(): void {
    this.load();
    this.events.refresh$.subscribe(() => this.load());
  }

  load(): void {
    const enterpriseId = this.localStorage.getIdEnterprise();
    if (!enterpriseId) {
      this.notes$ = of([]);
      return;
    }
    this.notes$ = this.noteService.getAll(enterpriseId).pipe(catchError(error => {
      this.messages.add({
        severity: 'error',
        summary: 'No se pudieron cargar las notas',
        detail: accountingErrorMessage(error, 'Actualiza la pantalla e inténtalo de nuevo.'),
      });
      return of([]);
    }));
  }

  edit(noteId: number): void { void this.router.navigate(['/financial/accounting-notes/edit', noteId]); }

  filteredNotes(notes: AccountingNoteResponse[]): AccountingNoteResponse[] {
    const query = this.searchText.trim().toLocaleLowerCase();
    return notes.filter(note => {
      const third = this.firstThirdParty(note);
      const matchesText = !query || [note.number, note.concept, third, note.documentTypeCode]
        .some(value => value?.toLocaleLowerCase().includes(query));
      return matchesText
        && (!this.filterStatus || note.status === this.filterStatus)
        && (!this.filterOrigin || (this.filterOrigin === '__AUTOMATIC__'
          ? note.originModule !== 'contapp-frontend'
          : note.originModule === this.filterOrigin))
        && (!this.dateFrom || note.date >= this.dateFrom)
        && (!this.dateTo || note.date <= this.dateTo);
    });
  }

  clearFilters(): void {
    this.searchText = '';
    this.filterStatus = '';
    this.filterOrigin = '';
    this.dateFrom = '';
    this.dateTo = '';
  }

  firstThirdParty(note: AccountingNoteResponse): string | null {
    return note.details?.find(line => line.thirdPartyDocument)?.thirdPartyDocument ?? null;
  }

  view(note: AccountingNoteResponse): void {
    const enterpriseId = this.localStorage.getIdEnterprise();
    if (!enterpriseId) {
      this.messages.add({ severity: 'warn', summary: 'Empresa no seleccionada', detail: 'Selecciona una empresa para consultar el asiento.' });
      return;
    }
    this.noteService.getById(note.id, enterpriseId).subscribe({
      next: fullNote => {
        this.selectedNote = fullNote;
        this.detailVisible = true;
      },
      error: error => this.messages.add({
        severity: 'error',
        summary: 'No se pudo cargar el asiento',
        detail: accountingErrorMessage(error, 'Actualiza la lista e inténtalo de nuevo.'),
      }),
    });
  }

  noteDebit(note: AccountingNoteResponse): number {
    return note.details?.reduce((sum, line) => sum + Number(line.debit || 0), 0) ?? 0;
  }

  noteCredit(note: AccountingNoteResponse): number {
    return note.details?.reduce((sum, line) => sum + Number(line.credit || 0), 0) ?? 0;
  }

  post(noteId: number): void {
    const enterpriseId = this.localStorage.getIdEnterprise();
    if (!enterpriseId) {
      this.messages.add({ severity: 'warn', summary: 'Empresa no seleccionada', detail: 'Selecciona una empresa para contabilizar la nota.' });
      return;
    }
    if (this.postingNoteIds.has(noteId)) return;

    this.postingNoteIds.add(noteId);
    this.noteService.postDraft(noteId, enterpriseId).subscribe({
      next: () => {
        this.events.refresh();
        this.postingNoteIds.delete(noteId);
        this.messages.add({ severity: 'success', summary: 'Nota contabilizada', detail: 'El borrador ahora forma parte de los movimientos contables.' });
      },
      error: error => {
        // Si se cortó la respuesta después del commit, una nueva consulta permite
        // distinguir ese caso de un fallo real y evita dejar la fila como DRAFT.
        this.noteService.getById(noteId, enterpriseId).subscribe({
          next: currentNote => {
            this.events.refresh();
            this.postingNoteIds.delete(noteId);
            if (currentNote.status === 'POSTED') {
              this.messages.add({
                severity: 'success',
                summary: 'Nota contabilizada',
                detail: 'El servidor confirmó la contabilización; se actualizó el estado de la nota.',
              });
              return;
            }
            this.messages.add({
              severity: 'error',
              summary: 'No fue posible contabilizar la nota',
              detail: accountingErrorMessage(error, 'La nota continúa como borrador. Verifica los datos e inténtalo de nuevo.'),
            });
          },
          error: () => {
            this.postingNoteIds.delete(noteId);
            this.messages.add({
              severity: 'error',
              summary: 'No se pudo confirmar el estado de la nota',
              detail: accountingErrorMessage(error, 'Actualiza la lista antes de volver a intentar contabilizarla.'),
            });
          },
        });
      },
    });
  }

  annulDraft(note: AccountingNoteResponse): void {
    const enterpriseId = this.localStorage.getIdEnterprise();
    if (!enterpriseId || note.status !== 'DRAFT' || note.originModule !== 'contapp-frontend') return;
    const reason = window.prompt('Motivo para descartar el borrador:');
    if (!reason?.trim()) return;
    this.noteService.annul(note.id, enterpriseId, note.originModule, reason.trim()).subscribe({
      next: () => {
        this.events.refresh();
        this.messages.add({ severity: 'success', summary: 'Borrador anulado', detail: 'Se conservó el registro en el historial.' });
      },
      error: (error) => this.messages.add({
        severity: 'error',
        summary: 'No fue posible anular',
        detail: accountingErrorMessage(error, 'Verifica que la nota sea un borrador manual de la empresa activa.'),
      }),
    });
  }

  severity(status: string): 'success' | 'info' | 'warn' | 'danger' | 'secondary' {
    switch (status) {
      case 'POSTED': return 'success';
      case 'ANNULLED': return 'danger';
      case 'DRAFT': return 'warn';
      default: return 'info';
    }
  }
}
